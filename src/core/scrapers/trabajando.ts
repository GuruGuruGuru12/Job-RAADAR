//! Trabajando.cl (Grupo 1): API JSON pública.
//! Lista `GET /api/searchjob?palabraClave={q}&pagina=1&orden=RANKING&tipoOrden=DESC`;
//! detalle `GET /api/ofertas/{idOferta}`.

import type { RawJob } from '../types.ts';
import { portalGetText } from './http.ts';
import { cleanWs, companyOrDefault, formatThousands, htmlToText, runKeywords, slugify, spanishDateToIso } from './parse.ts';
import type { Portal } from './types.ts';

const BASE = 'https://www.trabajando.cl';

type Json = Record<string, unknown>;

function rec(v: unknown): Json {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
}

export function parseTrabajandoSearch(body: string, keyword: string): RawJob[] {
  const data = rec(JSON.parse(body));
  const list = Array.isArray(data.ofertas) ? (data.ofertas as unknown[]) : [];
  const kslug = slugify(keyword) || 'programador';
  const jobs: RawJob[] = [];
  for (const raw of list) {
    const it = rec(raw);
    const id = cleanWs(String(it.idOferta ?? ''));
    const title = cleanWs(it.nombreCargo);
    if (!id || !title) continue;
    jobs.push({
      portal: 'trabajando',
      external_id: id,
      url: `${BASE}/trabajo-${kslug}/trabajo/${id}-${slugify(title)}`,
      title,
      company: companyOrDefault(it.nombreEmpresa),
      location: cleanWs(it.ubicacion) || null,
      modality_raw: null,
      salary_text: null,
      description: cleanWs(it.descripcionOferta),
      schedule_raw: cleanWs(it.nombreJornada) || null,
      published_at: spanishDateToIso(it.fechaPublicacion),
    });
  }
  return jobs;
}

/** Aplica `/api/ofertas/{id}` sobre el aviso base. */
export function applyTrabajandoDetail(job: RawJob, body: string): void {
  const d = rec(JSON.parse(body));
  const slug = cleanWs(d.slug);
  if (slug) {
    // Conserva el prefijo de búsqueda del portal: /trabajo-{q}/trabajo/{slug}
    const i = job.url.lastIndexOf('/trabajo/');
    job.url = `${i >= 0 ? job.url.slice(0, i) : `${BASE}/trabajo-programador`}/trabajo/${slug}`;
  }
  const title = cleanWs(d.nombreCargo);
  if (title) job.title = title;
  const company = companyOrDefault(cleanWs(d.nombreEmpresaFantasia) || d.nombreEmpresa);
  if (company !== 'Empresa no informada') job.company = company;
  const u = rec(d.ubicacion);
  const loc = [cleanWs(u.nombreComuna), cleanWs(u.nombreRegion)].filter(Boolean).join(', ');
  if (loc) job.location = loc;
  const jornada = cleanWs(d.nombreJornada);
  const parts = [htmlToText(String(d.descripcionOferta ?? '')), htmlToText(String(d.requisitosMinimos ?? ''))];
  if (jornada) {
    parts.push(`Jornada: ${jornada}`);
    job.schedule_raw = jornada;
  }
  const contrato = cleanWs(d.tiempoContrato);
  if (contrato) job.contract_raw = contrato;
  const desc = parts.filter(Boolean).join('\n\n');
  if (desc.length > (job.description ?? '').length) job.description = desc;
  const sueldo = Number(d.sueldo);
  if (d.mostrarSueldo === true && Number.isFinite(sueldo) && sueldo > 0) {
    job.salary_text = `$${formatThousands(sueldo)} (${cleanWs(d.nombreMoneda) || 'CLP'})`;
  }
  job.published_at = spanishDateToIso(d.fechaPublicacionFormatoIngles) ?? job.published_at;
}

export const trabajandoPortal: Portal = {
  id: 'trabajando',
  group: 1,
  display_name: 'Trabajando.cl',
  needs_browser: false,
  homepage: BASE,
  terms: 'API sin documentar; puede cambiar sin aviso.',
  scrape(req) {
    const get = (url: string) =>
      portalGetText(url, { headers: { Referer: BASE, Origin: BASE }, signal: req.signal, fetchImpl: req.fetchImpl });
    return runKeywords({
      portal: 'trabajando',
      req,
      async list(kw) {
        const url = `${BASE}/api/searchjob?palabraClave=${encodeURIComponent(kw)}&pagina=1&orden=RANKING&tipoOrden=DESC`;
        return parseTrabajandoSearch(await get(url), kw);
      },
      async detail(job) {
        applyTrabajandoDetail(job, await get(`${BASE}/api/ofertas/${job.external_id}`));
      },
    });
  },
};
