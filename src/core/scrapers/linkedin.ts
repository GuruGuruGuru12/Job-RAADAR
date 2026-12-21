//! LinkedIn Jobs Chile (Grupo 2): guest API pública (HTML sin sesión).
//! Lista `/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords={q}&location=Chile&start=N`;
//! detalle `/jobs-guest/jobs/api/jobPosting/{id}`.

import * as cheerio from 'cheerio';
import type { RawJob } from '../types.ts';
import { portalGetText } from './http.ts';
import { HTML_HEADERS, absolutize, cleanWs, companyOrDefault, htmlToText, runKeywords, spanishDateToIso } from './parse.ts';
import type { Portal } from './types.ts';

const BASE = 'https://www.linkedin.com';
const PAGE_SIZE = 25;

function searchUrl(kw: string, start: number): string {
  return `${BASE}/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${encodeURIComponent(kw)}&location=Chile&start=${start}`;
}

export function parseLinkedInSearch(html: string): RawJob[] {
  const $ = cheerio.load(html);
  const jobs: RawJob[] = [];
  $('div.base-card').each((_, el) => {
    const card = $(el);
    const link = card.find('a.base-card__full-link').first();
    const href = (link.attr('href') ?? '').trim();
    if (!href) return;
    const url = absolutize(BASE, href).split(/[?#]/)[0];
    const urnId = (card.attr('data-entity-urn') ?? '').split(':').pop() ?? '';
    const id = /^\d+$/.test(urnId) ? urnId : /(\d+)\/?$/.exec(url)?.[1];
    if (!id) return;
    const title = cleanWs(card.find('.base-search-card__title').first().text()) || cleanWs(link.text());
    if (!title) return;
    jobs.push({
      portal: 'linkedin',
      external_id: id,
      url,
      title,
      company: companyOrDefault(card.find('.base-search-card__subtitle').first().text()),
      location: cleanWs(card.find('.job-search-card__location').first().text()) || null,
      modality_raw: null,
      salary_text: null,
      description: '',
      published_at: spanishDateToIso(card.find('time').first().attr('datetime')),
    });
  });
  return jobs;
}

export function parseLinkedInDetail(html: string): string {
  const $ = cheerio.load(html);
  const node = $('div.description__text').first().length
    ? $('div.description__text').first()
    : $('.show-more-less-html__markup').first();
  const text = htmlToText(node.html())
    .replace(/^\s*(Show (more|less)|Mostrar (más|menos))\s*$/gim, '')
    .trim();
  if (!text) throw new Error('detalle sin descripción');
  return text;
}

export const linkedInPortal: Portal = {
  id: 'linkedin',
  group: 2,
  display_name: 'LinkedIn Jobs Chile',
  needs_browser: false,
  homepage: `${BASE}/jobs`,
  terms: 'Guest API sin sesión: LinkedIn limita resultados y puede responder 429/999.',
  scrape(req) {
    const get = (url: string, referer: string) =>
      portalGetText(url, { headers: { ...HTML_HEADERS, Referer: referer }, signal: req.signal, fetchImpl: req.fetchImpl });
    return runKeywords({
      portal: 'linkedin',
      req,
      async list(kw) {
        const out: RawJob[] = [];
        const ids = new Set<string>();
        for (let start = 0; out.length < req.maxPerKeyword && start <= 50; start += PAGE_SIZE) {
          let html: string;
          try {
            html = await get(searchUrl(kw, start), `${BASE}/jobs/search`);
          } catch (e) {
            if (start === 0) throw e; // páginas siguientes: conservar lo ya obtenido
            req.log?.(`[linkedin] página start=${start} falló: ${e instanceof Error ? e.message : String(e)}`);
            break;
          }
          const fresh = parseLinkedInSearch(html).filter((j) => !ids.has(j.external_id));
          if (fresh.length === 0) break;
          for (const j of fresh) ids.add(j.external_id);
          out.push(...fresh);
        }
        return out;
      },
      async detail(job, kw) {
        job.description = parseLinkedInDetail(
          await get(`${BASE}/jobs-guest/jobs/api/jobPosting/${job.external_id}`, searchUrl(kw, 0)),
        );
      },
    });
  },
};
