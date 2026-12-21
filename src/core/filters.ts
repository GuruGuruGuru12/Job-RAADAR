//! Filtros, deduplicación y normalización de ofertas crudas.

import { foldedMatches } from './keywords.ts';
import { detectWorkTerms } from './schedule.ts';
import type { Job, ModalityFilter, RawJob, SearchFilters } from './types.ts';
import { CONTRACT_LABEL, SCHEDULE_LABEL } from './types.ts';
import { canonicalUrl, fold, sha1, stripHtml, truncate } from './util.ts';

/** Separa términos escritos uno por línea, con coma o punto y coma. */
export function splitTerms(raw: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of (raw ?? '').split(/[,;\n]/)) {
    const t = part.trim();
    if (!t) continue;
    const k = fold(t);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

export function formatClp(n: number): string {
  return '$' + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/**
 * Valida el campo "Sueldo mínimo (CLP/mes)" tal como lo escribe el usuario.
 * Lanza un Error con mensaje en español si es inválido.
 */
export function parseMinSalary(raw: string): number | null {
  const t = (raw ?? '').trim();
  if (!t) return null;
  if (/[^0-9.,$\s]/.test(t)) {
    throw new Error(`Sueldo mínimo inválido: «${t}». Usa solo números, por ejemplo 1200000.`);
  }
  const digits = t.replace(/\D/g, '');
  if (!digits) throw new Error('Sueldo mínimo inválido: no contiene dígitos.');
  const n = Number(digits);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`Sueldo mínimo fuera de rango: «${t}»`);
  return n;
}

function parseLooseNumber(raw: string): number | null {
  let s = raw.trim().replace(/\s/g, '');
  if (!s) return null;
  // "1.234.567" o "1,234,567" → separadores de miles
  if (/^\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, '');
  // "1.200" (miles) o "1,5" (decimal)
  else if (/^\d{1,3}[.,]\d{3}$/.test(s)) s = s.replace(/[.,]/g, '');
  else s = s.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Detecta un sueldo mensual en pesos chilenos dentro de un texto.
 * Reconoce "$1.200.000", "CLP 1.200.000", "1,2 millones", "1200k", "1.2M".
 * Ignora montos en dólares y sueldos anuales. Devuelve null si no hay evidencia.
 */
export function detectMonthlyClp(text: string | null | undefined): number | null {
  if (!text) return null;
  const t = fold(String(text)).replace(/\u00a0/g, ' ');
  const candidates: number[] = [];
  const re =
    /(us\$|usd|usd\$|\$|clp|clp\$)?\s*(\d[\d.,]*)\s*(millones|millon|mm|m\b|mil|k\b|clp|pesos)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t)) !== null) {
    const prefix = m[1] ?? '';
    const numRaw = m[2] ?? '';
    const suffix = (m[3] ?? '').trim();
    const before = t.slice(Math.max(0, m.index - 28), m.index);
    const after = t.slice(re.lastIndex, re.lastIndex + 24);
    if (!/\d/.test(numRaw)) continue;
    // Sin moneda ni multiplicador no es evidencia de sueldo (evita fechas y códigos).
    const hasCurrency = prefix.includes('$') || prefix.includes('clp') || suffix === 'clp' || suffix === 'pesos';
    const hasMultiplier = ['millones', 'millon', 'mm', 'm', 'mil', 'k'].includes(suffix);
    if (!hasCurrency && !hasMultiplier) continue;
    const yearly = /anual\w*|annual\w*|al ano|por ano|\byear\b/;
    if (prefix.includes('us') || /\busd\b/.test(after) || yearly.test(before) || yearly.test(after)) continue;

    let value = parseLooseNumber(numRaw);
    if (value === null) continue;
    if (['millones', 'millon', 'mm', 'm'].includes(suffix)) value *= 1_000_000;
    else if (['mil', 'k'].includes(suffix)) value *= 1_000;
    if (value >= 250_000 && value <= 80_000_000) candidates.push(Math.round(value));
  }
  return candidates.length > 0 ? candidates[0] : null;
}

/** URL canónica de la oferta o, si no hay, una referencia estable del portal. */
export function jobHash(raw: Pick<RawJob, 'url' | 'portal' | 'external_id' | 'title' | 'company'>): string {
  const url = canonicalUrl(raw.url);
  if (url) return sha1('url:' + url);
  return sha1('ref:' + fold(`${raw.portal}|${raw.external_id}|${raw.title}|${raw.company}`));
}

/** Huella para deduplicar la misma vacante publicada en distintos portales. */
export function jobFingerprint(title: string, company: string, location: string | null | undefined): string {
  const norm = (s: string) =>
    fold(s)
      .replace(/\((?:m\/f\/d|m\/w\/d|h\/m\/d|f\/m\/d|remoto|remote|híbrido|hibrido)\)/g, ' ')
      .replace(/\b(remoto|remote|100%|full|h[ií]brido|presencial)\b/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const loc = norm(location ?? '')
    .split(' ')
    .slice(0, 2)
    .join(' ');
  return sha1(`fp:${norm(title)}|${norm(company)}|${loc}`);
}

/** Normaliza una oferta cruda: limpia HTML, recorta campos, calcula hash. */
export function normalizeRawJob(raw: RawJob, maxDescription = 12_000): RawJob {
  const description = stripHtml(raw.description ?? '');
  const url = canonicalUrl(raw.url) ?? '';
  const external_id = String(raw.external_id ?? '').trim() || jobHash(raw).slice(0, 16);
  const out: RawJob = {
    portal: raw.portal,
    external_id,
    url,
    title: truncate((raw.title ?? '').replace(/\s+/g, ' ').trim(), 200) || '(sin título)',
    company: truncate((raw.company ?? '').replace(/\s+/g, ' ').trim(), 120) || 'Empresa no informada',
    location: raw.location ? truncate(raw.location.replace(/\s+/g, ' ').trim(), 120) : null,
    modality_raw: raw.modality_raw ? truncate(raw.modality_raw.replace(/\s+/g, ' ').trim(), 120) : null,
    salary_text: raw.salary_text ? truncate(raw.salary_text.replace(/\s+/g, ' ').trim(), 160) : null,
    schedule_raw: raw.schedule_raw ? truncate(raw.schedule_raw.replace(/\s+/g, ' ').trim(), 160) : null,
    contract_raw: raw.contract_raw ? truncate(raw.contract_raw.replace(/\s+/g, ' ').trim(), 160) : null,
    description: truncate(description, maxDescription),
    tags: (raw.tags ?? []).map((t) => String(t).trim()).filter(Boolean).slice(0, 20),
    published_at: raw.published_at ?? null,
  };
  return out;
}

export interface FilterVerdict {
  ok: boolean;
  reason?: string;
}

/**
 * Reglas de descarte declaradas en la pestaña 1. La modalidad NO se filtra aquí:
 * depende de la verificación posterior de la IA.
 */
/** Coincidencia de un término excluido con límites de palabra («java» no excluye «JavaScript»). */
function hasExcludedTerm(hay: string, term: string): boolean {
  const needle = fold(term).trim();
  if (!needle) return false;
  const pattern = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${pattern}([^a-z0-9]|$)`).test(hay);
}

export function checkJobFilters(raw: RawJob, filters: SearchFilters): FilterVerdict {
  const hay = fold([raw.title, raw.description ?? '', (raw.tags ?? []).join(' ')].join('\n'));

  for (const term of filters.exclude_terms) {
    if (hasExcludedTerm(hay, term)) return { ok: false, reason: `término excluido «${term}»` };
  }
  if (filters.include_terms.length > 0) {
    const hit = filters.include_terms.some((term) => hay.includes(fold(term)));
    if (!hit) return { ok: false, reason: 'no contiene ninguno de los términos de inclusión' };
  }
  const company = fold(raw.company);
  for (const term of filters.blacklist_companies) {
    if (company.includes(fold(term))) return { ok: false, reason: `empresa en blacklist «${term}»` };
  }
  if (filters.min_salary && filters.min_salary > 0) {
    const salary = detectMonthlyClp(raw.salary_text) ?? detectMonthlyClp(raw.description);
    if (salary !== null && salary < filters.min_salary) {
      return {
        ok: false,
        reason: `sueldo informado (${formatClp(salary)}) menor al mínimo (${formatClp(filters.min_salary)})`,
      };
    }
  }
  if (filters.title_match && filters.keywords.length > 0) {
    const title = fold(raw.title);
    const hit = filters.keywords.some((k) => k.split(/\s+/).every((w) => !w || foldedMatches(title, w)));
    if (!hit) return { ok: false, reason: 'el título no contiene el cargo buscado' };
  }
  const wantsTerms =
    filters.schedules.length > 0 || filters.contracts.length > 0 || filters.min_hours !== null || filters.max_hours !== null;
  if (wantsTerms) {
    const t = detectWorkTerms(raw);
    const strict = filters.exclude_unknown_terms;
    if (filters.schedules.length > 0) {
      if (t.schedule === 'unknown') {
        if (strict) return { ok: false, reason: 'el aviso no indica jornada' };
      } else if (!filters.schedules.includes(t.schedule)) {
        return { ok: false, reason: `jornada «${SCHEDULE_LABEL[t.schedule]}» no está entre las elegidas` };
      }
    }
    if (filters.min_hours !== null || filters.max_hours !== null) {
      const h = t.weekly_hours;
      if (h === null) {
        if (strict) return { ok: false, reason: 'el aviso no indica horas semanales' };
      } else if ((filters.min_hours !== null && h < filters.min_hours) || (filters.max_hours !== null && h > filters.max_hours)) {
        return { ok: false, reason: `${h} horas semanales fuera del rango pedido` };
      }
    }
    if (filters.contracts.length > 0) {
      if (t.contract === 'unknown') {
        if (strict) return { ok: false, reason: 'el aviso no indica tipo de contrato' };
      } else if (!filters.contracts.includes(t.contract)) {
        return { ok: false, reason: `contrato «${CONTRACT_LABEL[t.contract]}» no está entre los elegidos` };
      }
    }
  }
  if (filters.location) {
    const locTerms = splitTerms(filters.location.replace(/[·|/]/g, ','));
    const jobLoc = fold(raw.location ?? '');
    const remoteish = /remot|teletrabajo|home ?office|anywhere|cualquier lugar|worldwide|latam|global/.test(jobLoc);
    if (locTerms.length > 0 && jobLoc && !remoteish) {
      const hitLoc = locTerms.some((t) => jobLoc.includes(fold(t)));
      const hitText = locTerms.some((t) => hay.includes(fold(t)));
      if (!hitLoc && !hitText) {
        return { ok: false, reason: `ubicación «${raw.location}» no coincide con «${filters.location}»` };
      }
    }
  }
  return { ok: true };
}

/** Filtro de modalidad aplicado a la lista ya verificada (pestaña 2). */
export function jobMatchesModality(job: Pick<Job, 'verified_modality'>, modality: ModalityFilter): boolean {
  switch (modality) {
    case 'all':
      return true;
    case 'remote_only':
      return job.verified_modality === 'real_remote';
    case 'hybrid':
      return job.verified_modality === 'hybrid';
    case 'onsite':
      return job.verified_modality === 'onsite';
  }
}
