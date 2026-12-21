//! Utilidades HTTP compartidas por los scrapers.

import type { FetchLike } from '../providers/http.ts';
import { extractApiError } from '../providers/http.ts';
import { timeoutSignal } from '../util.ts';

/** Cabeceras de un navegador real: algunos portales (GetOnBoard) rechazan clientes sin User-Agent. */
export const BROWSER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'es-CL,es;q=0.9,en;q=0.8',
};

export class PortalHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'PortalHttpError';
    this.status = status;
  }
}

export interface PortalFetchOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  /** Si se da, la solicitud es un POST JSON con este cuerpo. */
  jsonBody?: unknown;
}

/** GET (o POST JSON con `jsonBody`) que devuelve texto; lanza PortalHttpError con un mensaje legible si el estado no es 2xx. */
export async function portalGetText(url: string, opts: PortalFetchOptions = {}): Promise<string> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const { signal, cancel } = timeoutSignal(opts.timeoutMs ?? 30_000, opts.signal);
  if (signal.aborted) {
    cancel();
    const reason = (signal.reason as Error | undefined)?.message ?? 'Operación cancelada';
    throw new PortalHttpError(0, `sin conexión (${reason})`);
  }
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: opts.jsonBody === undefined ? 'GET' : 'POST',
      headers: {
        ...BROWSER_HEADERS,
        ...(opts.jsonBody === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(opts.headers ?? {}),
      },
      body: opts.jsonBody === undefined ? undefined : JSON.stringify(opts.jsonBody),
      signal,
    });
  } catch (e) {
    const reason = signal.aborted ? (signal.reason as Error | undefined)?.message : undefined;
    throw new PortalHttpError(0, `sin conexión (${reason ?? (e instanceof Error ? e.message : String(e))})`);
  } finally {
    cancel();
  }
  const text = await res.text();
  if (!res.ok) {
    throw new PortalHttpError(res.status, `HTTP ${res.status}${describeStatus(res.status)}`);
  }
  return text;
}

function describeStatus(status: number): string {
  switch (status) {
    case 403:
      return ' (acceso rechazado; suele ser un límite temporal de solicitudes del portal)';
    case 404:
      return ' (endpoint no encontrado)';
    case 429:
      return ' (demasiadas solicitudes; espera unos minutos)';
    case 500:
    case 502:
    case 503:
    case 504:
      return ' (error del servidor del portal)';
    default:
      return '';
  }
}

export async function portalGetJson<T = unknown>(url: string, opts: PortalFetchOptions = {}): Promise<T> {
  const text = await portalGetText(url, opts);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new PortalHttpError(200, `respuesta no JSON: ${extractApiError(null, text).slice(0, 80)}`);
  }
}
