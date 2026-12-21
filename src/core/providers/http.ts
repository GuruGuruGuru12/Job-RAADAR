//! Cliente HTTP mínimo sobre `fetch` con timeouts, cancelación y errores legibles.

import { timeoutSignal } from '../util.ts';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class HttpError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, message: string, body = '') {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

/** Une la URL base con una ruta, sin duplicar ni perder segmentos. */
export function joinUrl(base: string, path: string): string {
  const b = base.trim().replace(/\/+$/, '');
  const p = path.startsWith('/') ? path : '/' + path;
  return b + p;
}

export function extractApiError(data: unknown, fallbackText: string): string {
  const pick = (v: unknown): string | null => {
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (Array.isArray(v)) {
      const parts = v.map((x) => pick(x)).filter(Boolean) as string[];
      return parts.length ? parts.join('; ') : null;
    }
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      return pick(o.message) ?? pick(o.error) ?? pick(o.detail) ?? pick(o.msg);
    }
    return null;
  };
  const fromJson = pick((data as Record<string, unknown> | null)?.error) ?? pick(data);
  const msg = fromJson ?? (fallbackText || '').trim().slice(0, 300);
  return msg || 'sin detalle';
}

export interface HttpJsonOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}

export interface HttpJsonResult {
  status: number;
  data: unknown;
  text: string;
}

/** Realiza una petición JSON y devuelve el cuerpo parseado; lanza HttpError con un mensaje claro. */
export async function httpJson(url: string, opts: HttpJsonOptions = {}): Promise<HttpJsonResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const { signal, cancel } = timeoutSignal(opts.timeoutMs ?? 60_000, opts.signal);
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers: {
        Accept: 'application/json',
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.headers ?? {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal,
    });
  } catch (e) {
    const reason = signal.aborted ? (signal.reason as Error | undefined)?.message : undefined;
    let msg = reason ?? (e instanceof Error ? e.message : String(e));
    // Node solo dice «fetch failed»; la causa real (ECONNREFUSED, ENOTFOUND…) viene en e.cause.
    const code = (e as { cause?: { code?: string } })?.cause?.code;
    if (!reason && code) msg += ` (${code})`;
    if (!reason && code === 'ECONNREFUSED' && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/i.test(url)) {
      msg += ' — no hay ningún servidor escuchando en esa dirección; ¿está iniciado el servidor local? (FreeLLMAPI de escritorio usa el puerto 31415).';
    }
    throw new Error(`No se pudo conectar con ${hostOf(url)}: ${msg}`);
  } finally {
    cancel();
  }

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const detail = extractApiError(data, text);
    const hint =
      res.status === 401 || res.status === 403
        ? ' (revisa la API key y los permisos)'
        : res.status === 404
          ? ' (revisa la URL base y el modelo)'
          : res.status === 429
            ? ' (límite de uso alcanzado; espera un momento)'
            : '';
    throw new HttpError(res.status, `HTTP ${res.status}${hint}: ${detail}`, text);
  }
  if (data === null && text) {
    throw new Error(`Respuesta no JSON de ${hostOf(url)}: ${text.slice(0, 120)}`);
  }
  return { status: res.status, data: data ?? {}, text };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
