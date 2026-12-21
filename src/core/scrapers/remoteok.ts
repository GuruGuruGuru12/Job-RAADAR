//! Portal Remote OK: API pública (feed global, sin parámetro de búsqueda).

import { matchesAnyKeyword } from '../keywords.ts';
import type { RawJob } from '../types.ts';
import { fold, stripHtml, toIsoDate } from '../util.ts';
import { portalGetJson } from './http.ts';
import type { Portal, ScrapeOutcome, ScrapeRequest } from './types.ts';

const API = 'https://remoteok.com/api';
const HOMEPAGE = 'https://remoteok.com';

type Json = Record<string, unknown>;

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function isJobEntry(x: unknown): x is Json {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const o = x as Json;
  return (typeof o.id === 'string' || typeof o.id === 'number') && Boolean(str(o.position));
}

/** Convierte una entrada del feed en RawJob. El primer elemento del array es un aviso legal y se descarta. */
export function mapRemoteOkJob(x: Json): RawJob | null {
  if (!isJobEntry(x)) return null;
  const id = String(x.id).trim();
  const title = str(x.position);
  if (!id || !title) return null;
  const min = Number(x.salary_min);
  const max = Number(x.salary_max);
  let salary: string | null = null;
  if (Number.isFinite(min) && min > 0) {
    const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
    salary = Number.isFinite(max) && max > min ? `USD ${fmt(min)} – ${fmt(max)} anuales` : `USD ${fmt(min)} anuales`;
  }
  const tags = Array.isArray(x.tags) ? (x.tags as unknown[]).map((t) => str(t)).filter(Boolean) : [];
  return {
    portal: 'remoteok',
    external_id: id,
    url: str(x.apply_url) || str(x.url),
    title,
    company: str(x.company) || 'Empresa no informada',
    location: str(x.location) || null,
    modality_raw: 'Remoto',
    salary_text: salary,
    description: typeof x.description === 'string' ? x.description : '',
    tags: tags.slice(0, 12),
    published_at: toIsoDate(x.date ?? x.epoch),
  };
}

export const remoteOkPortal: Portal = {
  id: 'remoteok',
  group: 2,
  display_name: 'Remote OK',
  needs_browser: false,
  homepage: HOMEPAGE,
  terms: 'API pública (últimos ~100 avisos). Exige enlazar de vuelta y mencionar «Remote OK» como fuente.',
  async scrape(req: ScrapeRequest): Promise<ScrapeOutcome> {
    const errors: string[] = [];
    let list: unknown[] = [];
    try {
      const data = await portalGetJson(API, {
        headers: { Accept: 'application/json' },
        signal: req.signal,
        fetchImpl: req.fetchImpl,
      });
      list = Array.isArray(data) ? data : [];
    } catch (e) {
      return { jobs: [], errors: [`remoteok: ${e instanceof Error ? e.message : String(e)}`] };
    }

    const jobs: RawJob[] = [];
    const perKeyword = new Map<string, number>();
    for (const item of list) {
      if (!isJobEntry(item)) continue;
      const hay = fold(
        [str(item.position), (Array.isArray(item.tags) ? (item.tags as unknown[]).join(' ') : ''), stripHtml(str(item.description)).slice(0, 4000)].join('\n'),
      );
      if (!matchesAnyKeyword(hay, req.keywords)) continue;
      // Cuenta la oferta para cada keyword que la encontró y respeta el tope por keyword.
      let counted = false;
      for (const kw of req.keywords) {
        if (!matchesAnyKeyword(hay, [kw])) continue;
        const n = perKeyword.get(kw) ?? 0;
        if (n >= req.maxPerKeyword) continue;
        perKeyword.set(kw, n + 1);
        counted = true;
      }
      if (!counted) continue;
      const mapped = mapRemoteOkJob(item);
      if (mapped) jobs.push(mapped);
    }
    req.log?.(`[remoteok] ${jobs.length} avisos`);
    return { jobs, errors };
  },
};
