//! Bolsa Nacional de Empleo (Grupo 2): API JSON pública.
//! `POST https://bne.gob.cl/api/ofertas/busqueda?page={n}&size=20` con
//! `{"textoBusqueda": "<keyword>"}`; la respuesta ya trae la descripción.

import type { RawJob } from '../types.ts';
import { portalGetJson } from './http.ts';
import { cleanWs, companyOrDefault, runKeywords, spanishDateToIso } from './parse.ts';
import type { Portal } from './types.ts';

const BASE = 'https://bne.gob.cl';
const MAX_PAGES = 5;

type Json = Record<string, unknown>;

function rec(v: unknown): Json {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
}

function named(v: unknown): string {
  return cleanWs(rec(v).nombre);
}

export function mapBneItem(raw: unknown): RawJob | null {
  const it = rec(raw);
  const id = it.id;
  const title = cleanWs(it.nombrePuesto);
  if ((typeof id !== 'number' && typeof id !== 'string') || id === '' || !title) return null;
  const code = cleanWs(it.codigoOferta);
  const jornada = named(it.jornadaLaboral);
  const modalidad = named(it.tipoTrabajo);
  const extras = [jornada && `Jornada: ${jornada}`, modalidad && `Modalidad: ${modalidad}`].filter(Boolean).join(' | ');
  const desc = typeof it.descripcion === 'string' ? it.descripcion.replace(/\r\n/g, '\n').trim() : '';
  return {
    portal: 'bne',
    external_id: code ? `${id}:${code}` : String(id),
    url: `${BASE}/ofertas/${id}`,
    title,
    company: companyOrDefault(rec(it.empresario).nombreComercial),
    location: [named(it.comuna), named(it.region)].filter(Boolean).join(', ') || null,
    modality_raw: modalidad || null,
    salary_text: it.mostrarSueldo === true ? named(it.rangoSalarial) || null : null,
    description: [desc, extras].filter(Boolean).join('\n\n'),
    schedule_raw: jornada || null,
    tags: jornada ? [jornada] : [],
    published_at: spanishDateToIso(it.fechaPublicacion),
  };
}

export const bnePortal: Portal = {
  id: 'bne',
  group: 2,
  display_name: 'Bolsa Nacional de Empleo (BNE)',
  needs_browser: false,
  homepage: BASE,
  terms: 'API pública del Servicio Nacional de Capacitación y Empleo (SENCE).',
  scrape(req) {
    return runKeywords({
      portal: 'bne',
      req,
      async list(kw) {
        const out: RawJob[] = [];
        for (let page = 0; page < MAX_PAGES && out.length < req.maxPerKeyword; page++) {
          let data: Json;
          try {
            data = rec(
              await portalGetJson(`${BASE}/api/ofertas/busqueda?page=${page}&size=20`, {
                jsonBody: { textoBusqueda: kw },
                headers: { Referer: BASE, Origin: BASE },
                signal: req.signal,
                fetchImpl: req.fetchImpl,
              }),
            );
          } catch (e) {
            if (page === 0) throw e; // páginas siguientes: conservar lo ya obtenido
            req.log?.(`[bne] página ${page} falló: ${e instanceof Error ? e.message : String(e)}`);
            break;
          }
          const content = Array.isArray(data.content) ? (data.content as unknown[]) : [];
          if (content.length === 0) break;
          for (const item of content) {
            const job = mapBneItem(item);
            if (job) out.push(job);
          }
          if (page + 1 >= Math.max(1, Number(data.totalPages) || 1)) break;
        }
        return out;
      },
    });
  },
};
