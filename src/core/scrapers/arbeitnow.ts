//! Portal Arbeitnow: API pública del job board (foco europeo, remoto y presencial).

import { matchesAnyKeyword } from '../keywords.ts';
import type { RawJob } from '../types.ts';
import { fold, toIsoDate } from '../util.ts';
import { portalGetJson } from './http.ts';
import type { Portal, ScrapeOutcome, ScrapeRequest } from './types.ts';

const API = 'https://www.arbeitnow.com/api/job-board-api';
const HOMEPAGE = 'https://www.arbeitnow.com';

type Json = Record<string, unknown>;

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

export function mapArbeitnowJob(x: Json): RawJob | null {
  if (!x || typeof x !== 'object') return null;
  const title = str(x.title);
  const url = str(x.url);
  const slug = str(x.slug);
  if (!title || (!url && !slug)) return null;
  const tags = Array.isArray(x.tags) ? (x.tags as unknown[]).map((t) => str(t)).filter(Boolean) : [];
  for (const jt of Array.isArray(x.job_types) ? (x.job_types as unknown[]) : []) {
    const t = str(jt);
    if (t) tags.push(t);
  }
  return {
    portal: 'arbeitnow',
    external_id: slug || url,
    url: url || `${HOMEPAGE}/jobs/${slug}`,
    title,
    company: str(x.company_name) || 'Empresa no informada',
    location: str(x.location) || null,
    modality_raw: x.remote === true ? 'Remoto' : null,
    salary_text: null,
    description: typeof x.description === 'string' ? x.description : '',
    tags: tags.slice(0, 12),
    published_at: toIsoDate(x.created_at),
  };
}

export const arbeitnowPortal: Portal = {
  id: 'arbeitnow',
  group: 2,
  display_name: 'Arbeitnow',
  needs_browser: false,
  homepage: HOMEPAGE,
  terms: 'API gratuita sin clave; pide no abusar y agradece enlazar de vuelta. Mayoría de avisos en Europa (Alemania).',
  async scrape(req: ScrapeRequest): Promise<ScrapeOutcome> {
    let list: unknown[] = [];
    try {
      const data = (await portalGetJson(API, { signal: req.signal, fetchImpl: req.fetchImpl })) as Json;
      list = Array.isArray(data?.data) ? (data.data as unknown[]) : [];
    } catch (e) {
      return { jobs: [], errors: [`arbeitnow: ${e instanceof Error ? e.message : String(e)}`] };
    }
    const jobs: RawJob[] = [];
    const perKeyword = new Map<string, number>();
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const x = item as Json;
      const hay = fold([str(x.title), (Array.isArray(x.tags) ? (x.tags as unknown[]).join(' ') : ''), str(x.location), str(x.description).slice(0, 3000)].join('\n'));
      if (!matchesAnyKeyword(hay, req.keywords)) continue;
      let counted = false;
      for (const kw of req.keywords) {
        if (!matchesAnyKeyword(hay, [kw])) continue;
        const n = perKeyword.get(kw) ?? 0;
        if (n >= req.maxPerKeyword) continue;
        perKeyword.set(kw, n + 1);
        counted = true;
      }
      if (!counted) continue;
      const mapped = mapArbeitnowJob(x);
      if (mapped) jobs.push(mapped);
    }
    req.log?.(`[arbeitnow] ${jobs.length} avisos`);
    return { jobs, errors: [] };
  },
};
