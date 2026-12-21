//! Portal Remotive: API pública de empleos remotos.
//! Su documentación pide cómo máximo ~4 llamadas al día: se hace UNA llamada por barrido
//! (con la primera palabra clave) y el resto se filtra en local; el resultado se cachea 4 horas.

import { matchesAnyKeyword } from '../keywords.ts';
import type { RawJob } from '../types.ts';
import { fold, toIsoDate } from '../util.ts';
import { portalGetJson } from './http.ts';
import type { Portal, ScrapeOutcome, ScrapeRequest } from './types.ts';

const API = 'https://remotive.com/api/remote-jobs';
const HOMEPAGE = 'https://remotive.com';
const CACHE_TTL_MS = 4 * 60 * 60 * 1000;

type Json = Record<string, unknown>;

const cache = new Map<string, { at: number; jobs: RawJob[] }>();

/** Vacía la caché en memoria (pruebas). */
export function clearRemotiveCache(): void {
  cache.clear();
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

export function mapRemotiveJob(x: Json): RawJob | null {
  if (!x || typeof x !== 'object') return null;
  const title = str(x.title);
  const url = str(x.url);
  const id = x.id === undefined || x.id === null ? '' : String(x.id);
  if (!title || !url || !id) return null;
  const tags = Array.isArray(x.tags) ? (x.tags as unknown[]).map((t) => str(t)).filter(Boolean) : [];
  const category = str(x.category);
  if (category) tags.unshift(category);
  const jobType = str(x.job_type);
  return {
    portal: 'remotive',
    external_id: id,
    url,
    title,
    company: str(x.company_name) || 'Empresa no informada',
    location: str(x.candidate_required_location) || null,
    modality_raw: 'Remoto',
    salary_text: str(x.salary) || null,
    description: typeof x.description === 'string' ? x.description : '',
    tags: [...new Set(tags)].slice(0, 12),
    published_at: toIsoDate(x.publication_date),
  };
}

function jobHaystack(job: RawJob): string {
  return fold([job.title, (job.tags ?? []).join(' '), (job.description ?? '').slice(0, 3000)].join('\n'));
}

export const remotivePortal: Portal = {
  id: 'remotive',
  group: 2,
  display_name: 'Remotive',
  needs_browser: false,
  homepage: HOMEPAGE,
  terms: 'API pública; máx. ~4 llamadas al día, avisos con 24 h de retraso. Exige enlazar de vuelta y nombrar Remotive.',
  async scrape(req: ScrapeRequest): Promise<ScrapeOutcome> {
    const errors: string[] = [];
    const first = req.keywords[0] ?? '';
    if (!first) return { jobs: [], errors: [] };
    const limit = Math.min(100, Math.max(20, req.maxPerKeyword * 3));
    const key = `${first.toLowerCase()}|${limit}`;

    let all: RawJob[];
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      all = hit.jobs;
    } else {
      try {
        const url = `${API}?search=${encodeURIComponent(first)}&limit=${limit}`;
        const data = (await portalGetJson(url, { signal: req.signal, fetchImpl: req.fetchImpl })) as Json;
        const list = Array.isArray(data?.jobs) ? (data.jobs as Json[]) : [];
        all = list.map(mapRemotiveJob).filter((j): j is RawJob => j !== null);
        cache.set(key, { at: Date.now(), jobs: all });
      } catch (e) {
        return { jobs: [], errors: [`remotive: ${e instanceof Error ? e.message : String(e)}`] };
      }
    }

    const jobs: RawJob[] = [];
    const perKeyword = new Map<string, number>();
    for (const job of all) {
      const hay = jobHaystack(job);
      if (!matchesAnyKeyword(hay, req.keywords)) continue;
      let counted = false;
      for (const kw of req.keywords) {
        if (!matchesAnyKeyword(hay, [kw])) continue;
        const n = perKeyword.get(kw) ?? 0;
        if (n >= req.maxPerKeyword) continue;
        perKeyword.set(kw, n + 1);
        counted = true;
      }
      if (counted) jobs.push(job);
    }
    if (req.keywords.length > 1) {
      req.log?.(`[remotive] 1 llamada (búsqueda «${first}»), ${req.keywords.length - 1} palabra(s) clave filtradas en local`);
    }
    req.log?.(`[remotive] ${jobs.length} avisos`);
    return { jobs, errors };
  },
};
