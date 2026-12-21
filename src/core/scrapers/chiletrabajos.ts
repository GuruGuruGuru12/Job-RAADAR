//! Chiletrabajos (Grupo 1): HTML server-side.
//! Búsqueda `https://www.chiletrabajos.cl/encuentra-un-empleo?2={q}` (tarjetas
//! `div.col-sm-12.px-0[onclick]`); detalle `#detalle-oferta .job-item.detalle`.

import * as cheerio from 'cheerio';
import type { RawJob } from '../types.ts';
import { portalGetText } from './http.ts';
import { HTML_HEADERS, absolutize, cleanWs, companyOrDefault, htmlToText, runKeywords, spanishDateToIso } from './parse.ts';
import type { Portal } from './types.ts';

const BASE = 'https://www.chiletrabajos.cl';

export function parseChiletrabajosSearch(html: string, now?: Date): RawJob[] {
  const $ = cheerio.load(html);
  const jobs: RawJob[] = [];
  $('div.col-sm-12.px-0[onclick]').each((_, el) => {
    const card = $(el);
    const link = card.find('h2.title a').first();
    const href = (link.attr('href') ?? '').trim();
    const title = cleanWs(link.text());
    if (!href || !title) return; // tarjetas vacías / publicidad
    const url = absolutize(BASE, href);
    const id = /(\d+)\/?$/.exec(url)?.[1];
    if (!id) return;
    let company = '';
    let location: string | null = null;
    let published: string | null = null;
    card.find('h3.meta').each((i, meta) => {
      const m = $(meta);
      if (i === 0) {
        // Texto propio (empresa) sin el de los enlaces (ubicación).
        company = cleanWs(m.contents().filter((_, n) => n.type === 'text').text()).replace(/,$/, '').trim();
        location = cleanWs(m.find('a').last().text()) || null;
      } else {
        published = spanishDateToIso(m.text(), now) ?? published;
      }
    });
    jobs.push({
      portal: 'chiletrabajos',
      external_id: id,
      url,
      title,
      company: companyOrDefault(company),
      location,
      modality_raw: null,
      salary_text: null,
      description: '',
      published_at: published,
    });
  });
  return jobs;
}

/** Descripción del detalle: el hijo directo de `div.p-x-3` con más texto (sin botones). */
/** Botón del detalle con el ícono de maletín: «Full-time», «Part-time», «Por turnos»… */
export function parseChiletrabajosSchedule(html: string): string | null {
  const $ = cheerio.load(html);
  return cleanWs($('.botones-desc span.btn').has('i.fa-suitcase').first().text()) || null;
}

export function parseChiletrabajosDetail(html: string): string {
  const $ = cheerio.load(html);
  const px = $('#detalle-oferta .job-item.detalle div.p-x-3').first();
  if (px.length === 0) throw new Error('el detalle no trae el bloque de la oferta');
  let best = '';
  px.children('div').each((_, child) => {
    const cls = $(child).attr('class') ?? '';
    if (/botones-desc|social-share|form-group/.test(cls)) return;
    const text = htmlToText($(child).html());
    if (text.length > best.length) best = text;
  });
  if (!best) throw new Error('detalle sin descripción');
  return best;
}

export const chiletrabajosPortal: Portal = {
  id: 'chiletrabajos',
  group: 1,
  display_name: 'Chiletrabajos',
  needs_browser: false,
  homepage: BASE,
  terms: 'Scraping de HTML público; respetar pausas entre solicitudes.',
  scrape(req) {
    const get = (url: string) =>
      portalGetText(url, { headers: { ...HTML_HEADERS, Referer: BASE }, signal: req.signal, fetchImpl: req.fetchImpl });
    return runKeywords({
      portal: 'chiletrabajos',
      req,
      async list(kw) {
        return parseChiletrabajosSearch(await get(`${BASE}/encuentra-un-empleo?2=${encodeURIComponent(kw)}`));
      },
      async detail(job) {
        const html = await get(job.url);
        job.description = parseChiletrabajosDetail(html);
        job.schedule_raw = parseChiletrabajosSchedule(html);
      },
    });
  },
};
