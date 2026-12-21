//! Portal Jobicy: API pública de empleos remotos (últimos 50 avisos).

import { matchesAnyKeyword } from '../keywords.ts';
import type { RawJob } from '../types.ts';
import { fold, stripHtml, toIsoDate } from '../util.ts';
import { portalGetJson } from './http.ts';
import type { Portal, ScrapeOutcome, ScrapeRequest } from './types.ts';

const API = 'https://jobicy.com/api/v2/remote-jobs?count=50';
const HOMEPAGE = 'https://jobicy.com';

type Json = Record<string, unknown>;

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function salaryText(x: Json): string | null {
  const min = Number(x.annualSalaryMin);
  const max = Number(x.annualSalaryMax);
  const cur = str(x.salaryCurrency) || 'USD';
  if (!Number.isFinite(min) || min <= 0) return null;
  const fmt = (n: number) => n.toLocaleString('en-US');
  return Number.isFinite(max) && max > min
    ? `${cur} ${fmt(min)} – ${fmt(max)} anuales`
    : `${cur} ${fmt(min)} anuales`;
}

export function mapJobicyJob(x: Json): RawJob | null {
  if (!x || typeof x !== 'object') return null;
  const title = str(x.jobTitle);
  const url = str(x.url);
  const id = x.id === undefined || x.id === null ? '' : String(x.id);
  if (!title || !url || !id) return null;
  const tags: string[] = [];
  for (const k of ['jobIndustry', 'jobType', 'jobLevel'] as const) {
    const v = x[k];
    if (Array.isArray(v)) {
      for (const t of v) if (str(t)) tags.push(str(t));
    } else if (str(v)) {
      tags.push(str(v));
    }
  }
  // Si `jobDescription` viene vacío se usa el extracto (`jobExcerpt`).
  const description = str(x.jobDescription) || str(x.jobExcerpt);
  return {
    portal: 'jobicy',
    external_id: id,
    url,
    title,
    company: str(x.companyName) || 'Empresa no informada',
    location: str(x.jobGeo) || null,
    modality_raw: 'Remoto',
    salary_text: salaryText(x),
    description,
    tags: [...new Set(tags)].slice(0, 12),
    published_at: toIsoDate(x.pubDate),
  };
}

export const jobicyPortal: Portal = {
  id: 'jobicy',
  group: 2,
  display_name: 'Jobicy',
  needs_browser: false,
  homepage: HOMEPAGE,
  terms: 'API pública de empleos remotos; devuelve los últimos 50 avisos.',
  async scrape(req: ScrapeRequest): Promise<ScrapeOutcome> {
    let list: Json[] = [];
    try {
      const data = (await portalGetJson(API, { signal: req.signal, fetchImpl: req.fetchImpl })) as Json;
      list = Array.isArray(data?.jobs) ? (data.jobs as Json[]) : [];
    } catch (e) {
      return { jobs: [], errors: [`jobicy: ${e instanceof Error ? e.message : String(e)}`] };
    }
    const jobs: RawJob[] = [];
    const perKeyword = new Map<string, number>();
    for (const x of list) {
      const hay = fold([str(x.jobTitle), str(x.jobIndustry), str(x.jobLevel), stripHtml(str(x.jobExcerpt) || str(x.jobDescription)).slice(0, 2000)].join('\n'));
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
      const mapped = mapJobicyJob(x);
      if (mapped) jobs.push(mapped);
    }
    req.log?.(`[jobicy] ${jobs.length} avisos`);
    return { jobs, errors: [] };
  },
};
