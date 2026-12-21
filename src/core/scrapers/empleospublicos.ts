//! Empleos Públicos (Grupo 2): API JSON + detalle ASP.NET.
//! La API (`/apiConvocatorias.ashx?page=N&pageSize=120`) ignora búsquedas de varias
//! palabras, así que se pagina sin filtro (máx. 5 páginas) y se filtra en cliente por
//! Cargo + Área de Trabajo. El detalle aporta la descripción.

import * as cheerio from 'cheerio';
import type { RawJob } from '../types.ts';
import { portalGetJson, portalGetText } from './http.ts';
import {
  HTML_HEADERS,
  absolutize,
  cleanWs,
  formatThousands,
  htmlToText,
  runKeywords,
  spanishDateToIso,
  textHasKeyword,
} from './parse.ts';
import type { Portal } from './types.ts';

const BASE = 'https://www.empleospublicos.cl';
const MAX_PAGES = 5;

type Json = Record<string, unknown>;

function rec(v: unknown): Json {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
}

/** "2037452,00" → "$2.037.452". */
export function formatRenta(raw: unknown): string | null {
  const t = cleanWs(raw);
  if (!t) return null;
  const n = Number(t.replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) && n >= 1000 ? `$${formatThousands(n)}` : null;
}

export function mapEmpleosPublicosItem(raw: unknown, index: number): RawJob | null {
  const it = rec(raw);
  const href = cleanWs(it.url);
  const title = cleanWs(it.Cargo);
  if (!href || !title) return null;
  const url = absolutize(BASE, href);
  const renta = formatRenta(it['Renta Bruta']);
  const notes = [
    cleanWs(it['Tipo de Vacante']) && `Tipo de vacante: ${cleanWs(it['Tipo de Vacante'])}`,
    spanishDateToIso(it['Fecha Cierre Convocatoria']) &&
      `Cierre de convocatoria: ${spanishDateToIso(it['Fecha Cierre Convocatoria'])}`,
    cleanWs(it['Área de Trabajo']) && `Área de trabajo: ${cleanWs(it['Área de Trabajo'])}`,
  ].filter(Boolean);
  return {
    portal: 'empleospublicos',
    external_id: /[?&]i=(\d+)/.exec(url)?.[1] ?? `ep-${index}`,
    url,
    title,
    company: cleanWs(it['Institución / Entidad']) || cleanWs(it.Ministerio) || 'Empresa no informada',
    location: [cleanWs(it.Ciudad), cleanWs(it['Región'])].filter(Boolean).join(', ') || null,
    modality_raw: null,
    salary_text: renta ? `${renta} (Renta Bruta)` : null,
    contract_raw: cleanWs(it['Tipo de Vacante']) || null,
    description: notes.join(' | '),
    published_at: spanishDateToIso(it['Fecha Inicio']),
  };
}

/** Secciones útiles del detalle (descripción, funciones, perfil, requisitos). */
export function parseEmpleosPublicosDetail(html: string): string {
  const $ = cheerio.load(html);
  const parts: string[] = [];
  $('section.detail-template__module').each((idx, mod) => {
    const head = cleanWs($(mod).find('.detail-template__module-head').first().text()).toLowerCase();
    const text = htmlToText($(mod).html());
    const wanted =
      [0, 2, 3, 4].includes(idx) ||
      head.includes('descripción del cargo') ||
      head.includes('perfil de la función') ||
      head.includes('vacantes') ||
      text.toLowerCase().startsWith('requisitos generales');
    if (wanted && text) parts.push(text);
  });
  if (parts.length === 0) throw new Error('el detalle no trae secciones de la convocatoria');
  return parts.join('\n\n');
}

export const empleosPublicosPortal: Portal = {
  id: 'empleospublicos',
  group: 2,
  display_name: 'Empleos Públicos',
  needs_browser: false,
  homepage: BASE,
  terms: 'Convocatorias públicas del Servicio Civil; la API no filtra por texto (filtrado local).',
  scrape(req) {
    let all: Promise<unknown[]> | null = null;
    // Descarga el listado completo una sola vez por barrido (máx. 5 x 120 convocatorias).
    const items = () =>
      (all ??= (async () => {
        const out: unknown[] = [];
        for (let page = 1; page <= MAX_PAGES; page++) {
          let data: Json;
          try {
            data = rec(
              await portalGetJson(`${BASE}/apiConvocatorias.ashx?page=${page}&pageSize=120`, {
                headers: { Referer: BASE },
                signal: req.signal,
                fetchImpl: req.fetchImpl,
              }),
            );
          } catch (e) {
            if (page === 1) throw e;
            req.log?.(`[empleospublicos] página ${page} falló: ${e instanceof Error ? e.message : String(e)}`);
            break;
          }
          const list = Array.isArray(data.data) ? (data.data as unknown[]) : [];
          out.push(...list);
          if (list.length === 0 || out.length >= Number(data.total)) break;
        }
        return out;
      })());
    return runKeywords({
      portal: 'empleospublicos',
      req,
      delayMs: 0,
      async list(kw) {
        const jobs: RawJob[] = [];
        (await items()).forEach((raw, i) => {
          const it = rec(raw);
          if (!textHasKeyword(`${cleanWs(it.Cargo)} ${cleanWs(it['Área de Trabajo'])}`, kw)) return;
          const job = mapEmpleosPublicosItem(raw, i);
          if (job) jobs.push(job);
        });
        return jobs;
      },
      async detail(job) {
        const html = await portalGetText(job.url, {
          headers: { ...HTML_HEADERS, Referer: BASE },
          signal: req.signal,
          fetchImpl: req.fetchImpl,
        });
        job.description = [parseEmpleosPublicosDetail(html), job.description].filter(Boolean).join('\n\n');
      },
    });
  },
};
