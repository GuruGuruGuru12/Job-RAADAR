//! Utilidades de texto, red y concurrencia sin dependencias externas.

import { createHash } from 'node:crypto';

export function nowIso(): string {
  return new Date().toISOString();
}

export function sha1(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function abortError(): Error {
  const e = new Error('Operación cancelada');
  e.name = 'AbortError';
  return e;
}

export function isAbortError(e: unknown): boolean {
  return Boolean(e && typeof e === 'object' && (e as { name?: string }).name === 'AbortError');
}

/** Crea un AbortError a partir de un timeout propio. */
export function timeoutSignal(ms: number, parent?: AbortSignal): { signal: AbortSignal; cancel: () => void } {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(new Error(`timeout de ${ms} ms`)), ms);
  const onParent = () => ctrl.abort(abortError());
  if (parent) {
    if (parent.aborted) ctrl.abort(abortError());
    else parent.addEventListener('abort', onParent, { once: true });
  }
  return {
    signal: ctrl.signal,
    cancel: () => {
      clearTimeout(t);
      parent?.removeEventListener('abort', onParent);
    },
  };
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  laquo: '«',
  raquo: '»',
  aacute: 'á',
  eacute: 'é',
  iacute: 'í',
  oacute: 'ó',
  uacute: 'ú',
  ntilde: 'ñ',
  Aacute: 'Á',
  Eacute: 'É',
  Iacute: 'Í',
  Oacute: 'Ó',
  Uacute: 'Ú',
  Ntilde: 'Ñ',
  uuml: 'ü',
  ordf: 'ª',
  ordm: 'º',
  deg: '°',
  bull: '•',
  middot: '·',
  euro: '€',
};

export function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeFromCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeFromCode(parseInt(d, 10)))
    .replace(/&([a-zA-Z]+);/g, (m, name) => ENTITIES[name] ?? m);
}

function safeFromCode(code: number): string {
  try {
    return Number.isFinite(code) ? String.fromCodePoint(code) : '';
  } catch {
    return '';
  }
}

/** Convierte HTML de un aviso en texto plano legible. */
export function stripHtml(html: string | null | undefined): string {
  if (!html) return '';
  let t = String(html);
  t = t.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ');
  t = t.replace(/<br\s*\/?>/gi, '\n');
  t = t.replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n');
  t = t.replace(/<li[^>]*>/gi, '• ');
  t = t.replace(/<[^>]+>/g, ' ');
  t = decodeEntities(t);
  t = t.replace(/\r/g, '');
  t = t.replace(/[ \t\f\v\u00a0]+/g, ' ');
  t = t.replace(/ *\n */g, '\n');
  t = t.replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

/** Minúsculas y sin diacríticos, para comparar términos. */
export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 1)).trimEnd() + '…';
}

/** Primera oración (o fragmento) que contiene la aguja; sirve como evidencia literal. */
export function sentenceContaining(text: string, needle: string, maxLen = 280): string {
  const idx = fold(text).indexOf(fold(needle));
  if (idx < 0) return '';
  const before = text.slice(0, idx);
  const start = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('. '), before.lastIndexOf('• ')) + 1;
  const rest = text.slice(idx);
  const m = rest.match(/[.!?\n]/);
  const end = m && m.index !== undefined ? idx + m.index + 1 : text.length;
  return truncate(text.slice(start, end).replace(/\s+/g, ' ').trim(), maxLen);
}

const TRACKING = /^(utm_[a-z]+|gclid|fbclid|ref|refid|source|mc_cid|mc_eid|trk|trackingid)$/i;

/** URL canónica: sin fragmentos ni parámetros de seguimiento; null si no es http(s). */
export function canonicalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    for (const key of [...u.searchParams.keys()]) {
      if (TRACKING.test(key)) u.searchParams.delete(key);
    }
    u.hostname = u.hostname.toLowerCase();
    // Quita la barra final de la ruta también cuando hay query («/empleos/1/?id=7» → «/empleos/1?id=7»).
    if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
    let s = u.toString();
    if (s.endsWith('/')) s = s.slice(0, -1);
    return s;
  } catch {
    return null;
  }
}

/** Ejecuta `worker` sobre `items` con un máximo de tareas en paralelo, preservando el orden. */
export async function mapPool<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const n = Math.max(1, Math.min(limit, items.length || 1));
  const run = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: n }, run));
  return results;
}

/**
 * Extrae el primer objeto/array JSON válido de la respuesta de un modelo
 * (tolera cercas de código ```json y texto alrededor).
 */
export function extractJson(text: string): unknown {
  const cleaned = text
    .replace(/^\uFEFF/, '')
    .replace(/```(?:json)?\s*/gi, '')
    .replace(/```/g, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    // sigue con búsqueda de bloques
  }
  for (const [open, close] of [
    ['{', '}'],
    ['[', ']'],
  ] as const) {
    const start = cleaned.indexOf(open);
    const end = cleaned.lastIndexOf(close);
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        // probar siguiente estrategia
      }
    }
  }
  throw new Error('La respuesta del modelo no contiene JSON válido');
}

export function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return [v.trim()];
  return [];
}

export function toIsoDate(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // segundos o milisegundos epoch
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const s = String(raw).trim();
  if (/^\d{9,13}$/.test(s)) return toIsoDate(Number(s));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

/** Corta un texto de forma segura para incluirlo en un prompt. */
export function promptText(text: string, max: number): string {
  const t = (text ?? '').replace(/\u0000/g, '').trim();
  return t.length <= max ? t : t.slice(0, max) + '\n[…texto recortado…]';
}
