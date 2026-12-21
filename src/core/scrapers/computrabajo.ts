//! Computrabajo Chile (Grupo 1): HTML server-side.
//! Búsqueda `https://cl.computrabajo.com/trabajo-de-{slug}` (tarjetas `article.box_offer`);
//! detalle `/ofertas-de-trabajo/...` (`div[div-link="oferta"]`).

import * as cheerio from 'cheerio';
import type { RawJob } from '../types.ts';
import { portalGetText } from './http.ts';
import {
  HTML_HEADERS,
  absolutize,
  cleanWs,
  companyOrDefault,
  htmlToText,
  runKeywords,
  slugify,
  spanishDateToIso,
} from './parse.ts';
import type { Portal } from './types.ts';

const BASE = 'https://cl.computrabajo.com';
const MODALITY_RE = /remoto|teletrabajo|home office|h[ií]brido|presencial/i;

export function parseComputrabajoSearch(html: string, now?: Date): RawJob[] {
  const $ = cheerio.load(html);
  const jobs: RawJob[] = [];
  $('article.box_offer').each((_, el) => {
    const card = $(el);
    const link = card.find('h2 a').first();
    const href = (link.attr('href') ?? '').trim();
    const title = cleanWs(link.text());
    if (!href || !title) return;
    const url = absolutize(BASE, href).split('#')[0];
    const external_id = card.attr('data-id') || card.attr('id') || url.split('/').pop()!.split('-').pop()!;
    let location: string | null = null;
    card.find('p.fs16').each((_, p) => {
      if (!location && $(p).find('a').length === 0) location = cleanWs($(p).text()) || null;
    });
    let salary: string | null = null;
    let modality: string | null = null;
    card.find('div.fs13 span.dIB').each((_, chip) => {
      const t = cleanWs($(chip).text());
      if (!t) return;
      if ($(chip).find('span.i_salary').length > 0 || t.includes('$')) salary = t;
      else if ($(chip).find('span.i_home_office').length > 0 || MODALITY_RE.test(t)) modality = t;
    });
    jobs.push({
      portal: 'computrabajo',
      external_id,
      url,
      title,
      company: companyOrDefault(card.find('a[offer-grid-article-company-url]').first().text()),
      location,
      modality_raw: modality,
      salary_text: salary,
      description: '',
      published_at: spanishDateToIso(card.find('p.fs13.fc_aux').first().text(), now),
    });
  });
  return jobs;
}

/** Completa descripción, modalidad y sueldo desde el detalle. */
export function applyComputrabajoDetail(job: RawJob, html: string): void {
  const $ = cheerio.load(html);
  const box = $("div[div-link='oferta']").first();
  if (box.length === 0) throw new Error('el detalle no trae el bloque de la oferta');
  const parts: string[] = [];
  const body = htmlToText(box.find('p.mbB').first().html());
  if (body) parts.push(body);
  let reqs = box.find('ul.disc li').map((_, li) => cleanWs($(li).text())).get().filter(Boolean);
  if (reqs.length === 0) {
    let after = false;
    box.find('p').each((_, p) => {
      const t = cleanWs($(p).text());
      if (/requerimiento/i.test(t)) after = true;
      else if (after && t) reqs.push(t);
    });
  }
  if (reqs.length) parts.push(`Requerimientos:\n${reqs.map((r) => `- ${r}`).join('\n')}`);
  box.find('p.fc_aux').each((_, p) => {
    const t = cleanWs($(p).text());
    if (t && !parts.some((x) => x.includes(t))) parts.push(t);
  });
  const description = parts.join('\n\n');
  if (description.length > (job.description ?? '').length) job.description = description;
  box.find('div.mbB span.tag').each((_, tag) => {
    const t = cleanWs($(tag).text());
    if (!t) return;
    if (t.includes('$')) job.salary_text ??= t;
    else if (MODALITY_RE.test(t)) job.modality_raw = t;
    else if (/contrato/i.test(t)) job.contract_raw = t;
    else if (/jornada|horas|tiempo|turno|part|full/i.test(t)) job.schedule_raw = t;
  });
}

export const computrabajoPortal: Portal = {
  id: 'computrabajo',
  group: 1,
  display_name: 'Computrabajo Chile',
  needs_browser: false,
  homepage: BASE,
  terms: 'Scraping de HTML público; bloquea con 403 si se consulta muy seguido.',
  scrape(req) {
    return runKeywords({
      portal: 'computrabajo',
      req,
      async list(kw) {
        const html = await portalGetText(`${BASE}/trabajo-de-${slugify(kw)}`, {
          headers: { ...HTML_HEADERS, Referer: `${BASE}/` },
          signal: req.signal,
          fetchImpl: req.fetchImpl,
        });
        return parseComputrabajoSearch(html);
      },
      async detail(job) {
        const html = await portalGetText(job.url, {
          headers: { ...HTML_HEADERS, Referer: `${BASE}/` },
          signal: req.signal,
          fetchImpl: req.fetchImpl,
        });
        applyComputrabajoDetail(job, html);
      },
    });
  },
};
