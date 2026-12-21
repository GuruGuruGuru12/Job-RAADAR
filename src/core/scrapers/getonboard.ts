//! Portal GetOnBoard (Chile / LatAm): API pública v0 de búsqueda de empleos.

import type { RawJob } from '../types.ts';
import { sleep, stripHtml, toIsoDate } from '../util.ts';
import { PortalHttpError, portalGetJson } from './http.ts';
import type { Portal, ScrapeOutcome, ScrapeRequest } from './types.ts';

const API = 'https://www.getonbrd.com/api/v0/search/jobs';
const HOMEPAGE = 'https://www.getonbrd.com';
const PER_KEYWORD_DELAY_MS = 400;

type Json = Record<string, unknown>;

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function asRecord(v: unknown): Json {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
}

function modalityFromRaw(a: Json): string | null {
  const m = str(a.remote_modality).toLowerCase();
  if (m === 'remote_local') return 'Remoto (Chile)';
  if (m === 'remote_global') return 'Remoto (global)';
  if (m === 'hybrid') return 'Híbrido';
  if (m === 'onsite' || m === 'presential' || m === 'in_person') return 'Presencial';
  if (a.remote === true) return 'Remoto';
  return null;
}

function salaryText(a: Json): string | null {
  const min = Number(a.min_salary);
  const max = Number(a.max_salary);
  const hasMin = Number.isFinite(min) && min > 0;
  const hasMax = Number.isFinite(max) && max > 0;
  if (!hasMin && !hasMax) return null;
  const fmt = (n: number) => n.toLocaleString('en-US');
  if (hasMin && hasMax && min !== max) return `USD ${fmt(min)} – ${fmt(max)} (según aviso)`;
  return `USD ${fmt(hasMin ? min : max)} (según aviso)`;
}

/** Une las secciones HTML del aviso en un solo texto con encabezados. */
export function buildGetOnBoardDescription(a: Json): string {
  const sections: [string, unknown][] = [
    [str(a.description_headline), a.description],
    ['Proyecto', a.projects],
    [str(a.functions_headline), a.functions],
    [str(a.benefits_headline), a.benefits],
    [str(a.desirable_headline), a.desirable],
  ];
  const parts: string[] = [];
  for (const [heading, html] of sections) {
    const text = stripHtml(typeof html === 'string' ? html : '');
    if (!text) continue;
    parts.push(heading ? `${heading}\n${text}` : text);
  }
  return parts.join('\n\n');
}

export function mapGetOnBoardItem(item: unknown): RawJob | null {
  const it = asRecord(item);
  const a = asRecord(it.attributes);
  const id = str(it.id);
  const title = str(a.title);
  if (!id || !title) return null;
  const company = str(asRecord(asRecord(asRecord(a.company).data).attributes).name) || 'Empresa no informada';
  const links = asRecord(it.links);
  const url = str(links.public_url) || `${HOMEPAGE}/jobs/${id}`;
  const countries = Array.isArray(a.countries) ? (a.countries as unknown[]).map(String).filter(Boolean) : [];
  const location = countries.length > 0 ? countries.join(', ') : null;
  const tags: string[] = [];
  const cat = str(a.category_name);
  if (cat) tags.push(cat);
  for (const perk of Array.isArray(a.perks) ? (a.perks as unknown[]) : []) {
    const p = str(perk).replace(/_/g, ' ');
    if (p) tags.push(p);
  }
  return {
    portal: 'getonboard',
    external_id: id,
    url,
    title,
    company,
    location,
    modality_raw: modalityFromRaw(a),
    salary_text: salaryText(a),
    description: buildGetOnBoardDescription(a),
    tags: tags.slice(0, 12),
    published_at: toIsoDate(a.published_at),
  };
}

export const getOnBoardPortal: Portal = {
  id: 'getonboard',
  group: 2,
  display_name: 'GetOnBoard',
  needs_browser: false,
  homepage: HOMEPAGE,
  terms: 'API pública sin clave. Exige mostrar «Get on Board» como fuente y enlazar cada oferta.',
  async scrape(req: ScrapeRequest): Promise<ScrapeOutcome> {
    const jobs: RawJob[] = [];
    const errors: string[] = [];
    const seen = new Set<string>();
    const perPage = Math.min(50, Math.max(1, req.maxPerKeyword));
    let stop = false;

    for (let i = 0; i < req.keywords.length && !stop; i++) {
      const kw = req.keywords[i];
      if (i > 0) await sleep(PER_KEYWORD_DELAY_MS, req.signal);
      const url = `${API}?query=${encodeURIComponent(kw)}&per_page=${perPage}&expand[]=company`;
      try {
        const data = (await portalGetJson(url, { signal: req.signal, fetchImpl: req.fetchImpl })) as Json;
        const list = Array.isArray(data.data) ? (data.data as unknown[]) : [];
        let added = 0;
        for (const item of list) {
          const mapped = mapGetOnBoardItem(item);
          if (!mapped || seen.has(mapped.external_id)) continue;
          seen.add(mapped.external_id);
          jobs.push(mapped);
          added++;
          if (added >= req.maxPerKeyword) break;
        }
        req.log?.(`[getonboard] «${kw}»: ${added} avisos`);
      } catch (e) {
        const status = e instanceof PortalHttpError ? e.status : 0;
        const msg = e instanceof Error ? e.message : String(e);
        errors.push(`getonboard «${kw}»: ${msg}`);
        // 403/429: el portal está limitando solicitudes; no insistir con más palabras clave.
        if (status === 403 || status === 429) stop = true;
      }
    }
    return { jobs, errors };
  },
};
