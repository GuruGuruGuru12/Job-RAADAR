//! Utilidades compartidas por los portales chilenos: texto, fechas en español, URLs y el
//! bucle por palabra clave con detalle por aviso.

import type { RawJob } from '../types.ts';
import { errorMessage, fold, sleep, stripHtml } from '../util.ts';
import { PortalHttpError } from './http.ts';
import type { ScrapeOutcome, ScrapeRequest } from './types.ts';

/** Colapsa espacios (incluidos saltos de línea) a uno solo. */
export function cleanWs(s: unknown): string {
  return typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '';
}

export const htmlToText = stripHtml;

/** Cabeceras para páginas HTML (las de `http.ts` piden JSON). */
export const HTML_HEADERS: Record<string, string> = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

/** "Analista Programador" → "analista-programador". */
export function slugify(s: string): string {
  return fold(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function absolutize(base: string, href: string): string {
  try {
    return new URL(href.trim(), base.endsWith('/') ? base : `${base}/`).href;
  } catch {
    return href.trim();
  }
}

/** Empresas que el portal publica como confidenciales se tratan como no informadas. */
export function companyOrDefault(raw: unknown): string {
  const c = cleanWs(raw);
  const n = fold(c).replace(/[^a-z ]/g, '').trim();
  return !c || n === 'confidencial' || n === 'empresa confidencial' ? 'Empresa no informada' : c;
}

/** 2037452 → "2.037.452". */
export function formatThousands(n: number): string {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

const MONTHS: Record<string, number> = {
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8,
  septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
};

function ymd(y: number, m: number, d: number): string | null {
  if (!(y > 1900 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function localDate(d: Date): string {
  return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate())!;
}

/**
 * Fechas de portales chilenos a `YYYY-MM-DD`: "17 de Diciembre de 2026", "02-12-2026",
 * "17/12/2026 16:52", ISO, y relativas ("Hace 2 días", "Publicado hace 3 horas", "Ayer",
 * "Hoy", "hace más de 30 días") contadas desde `now`.
 */
export function spanishDateToIso(raw: unknown, now: Date = new Date()): string | null {
  const t = cleanWs(raw);
  if (!t) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (iso) return ymd(+iso[1], +iso[2], +iso[3]);
  const low = fold(t);

  const rel = /hace\s+(?:mas\s+de\s+)?(\d+)\+?\s*(minuto|min|hora|h\b|dia|semana|mes)/.exec(low);
  if (rel || /\b(hoy|ayer|recien|just posted|today)\b/.test(low)) {
    let days = 0;
    if (rel) {
      const n = Number(rel[1]);
      const unit = rel[2];
      if (unit === 'dia') days = n;
      else if (unit === 'semana') days = n * 7;
      else if (unit === 'mes') days = n * 30;
    } else if (/\bayer\b/.test(low)) days = 1;
    const d = new Date(now);
    d.setDate(d.getDate() - days);
    return localDate(d);
  }

  const long = /(\d{1,2})\s+de\s+([a-z]+)\s+(?:de|del)\s+(\d{4})/.exec(low);
  if (long && MONTHS[long[2]]) return ymd(+long[3], MONTHS[long[2]], +long[1]);
  const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/.exec(t);
  if (dmy) return ymd(+dmy[3], +dmy[2], +dmy[1]);
  return null;
}

/** `true` si cada palabra de la keyword aparece en el texto (sin tildes, prefijo de palabra). */
export function textHasKeyword(text: string, keyword: string): boolean {
  const words = fold(keyword).split(/[^a-z0-9]+/).filter(Boolean);
  if (words.length === 0) return true;
  const tokens = fold(text).split(/[^a-z0-9]+/).filter(Boolean);
  return words.every((w) => tokens.some((tok) => tok.startsWith(w.length > 5 ? w.slice(0, w.length - 1) : w)));
}

export interface KeywordRun {
  portal: string;
  req: ScrapeRequest;
  /** Lista de avisos base para una keyword (ya recortada o no; se recorta a maxPerKeyword). */
  list(keyword: string): Promise<RawJob[]>;
  /** Completa el aviso con su página de detalle; un fallo no descarta el aviso. */
  detail?(job: RawJob, keyword: string): Promise<void>;
  delayMs?: number;
}

/**
 * Bucle común: una búsqueda por keyword, recorte, detalle por aviso y deduplicado por
 * `external_id`. Los fallos de detalle se registran (no se tragan) y se resumen en `errors`.
 */
export async function runKeywords(run: KeywordRun): Promise<ScrapeOutcome> {
  const { portal, req } = run;
  const jobs: RawJob[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  const keywords = req.keywords.map((k) => k.trim()).filter(Boolean);
  if (keywords.length === 0) keywords.push('programador');
  const max = Math.max(1, req.maxPerKeyword);

  for (let i = 0; i < keywords.length; i++) {
    const kw = keywords[i];
    if (i > 0) await sleep(run.delayMs ?? 400, req.signal);
    let batch: RawJob[];
    try {
      batch = (await run.list(kw)).filter((j) => j.external_id && !seen.has(j.external_id)).slice(0, max);
    } catch (e) {
      if (req.signal?.aborted) throw e;
      errors.push(`${portal} «${kw}»: ${errorMessage(e)}`);
      const status = e instanceof PortalHttpError ? e.status : 0;
      // 403/429: el portal está limitando solicitudes; no insistir con más palabras clave.
      if (status === 403 || status === 429) break;
      continue;
    }
    const detailErrors: string[] = [];
    if (run.detail) {
      for (const job of batch) {
        if (req.signal?.aborted) break;
        try {
          await run.detail(job, kw);
        } catch (e) {
          if (req.signal?.aborted) throw e;
          const msg = `${job.url}: ${errorMessage(e)}`;
          detailErrors.push(msg);
          req.log?.(`[${portal}] detalle falló ${msg}`);
        }
      }
    }
    if (detailErrors.length > 0) {
      errors.push(`${portal} «${kw}»: ${detailErrors.length} de ${batch.length} detalles fallaron (${detailErrors[0]})`);
    }
    for (const j of batch) seen.add(j.external_id);
    jobs.push(...batch);
    req.log?.(`[${portal}] «${kw}»: ${batch.length} avisos`);
  }
  return { jobs, errors };
}
