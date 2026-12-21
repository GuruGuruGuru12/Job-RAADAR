//! Prompts y parsers para evaluación de ofertas, agente de búsqueda y adaptación de CV.

import type {
  AgentLead,
  AgentSearchRequest,
  CvProfileData,
  CvProposalData,
  Job,
  JobEvaluation,
  SearchFilters,
  VerifiedModality,
  WebResult,
} from '../types.ts';
import { MODALITY_LABEL, VERIFIED_MODALITIES, normalizeCvProposal } from '../types.ts';
import {
  asStringArray,
  canonicalUrl,
  clamp,
  extractJson,
  fold,
  promptText,
  truncate,
} from '../util.ts';

export interface PromptPair {
  system: string;
  user: string;
}

// ---------------------------------------------------------------- Evaluación

export function evaluationPrompt(job: Job, filters: SearchFilters): PromptPair {
  const system = `Eres un analista de ofertas de empleo en Chile. Evalúas el encaje de una oferta con las preferencias del candidato y verificas la modalidad de trabajo usando SOLO evidencia textual literal del aviso.

Criterios de modalidad:
- "real_remote": el aviso dice explícitamente que el trabajo es 100% remoto / teletrabajo / full remote, sin exigir días presenciales.
- "fake_remote": se anuncia como remoto pero exige asistir a oficina (total o parcialmente), residir en una ciudad concreta para ir a la oficina, o el texto contradice el "remoto".
- "hybrid": combina días remotos y presenciales.
- "onsite": el trabajo es presencial.
- "unclear": el aviso no permite determinarlo (no hay información suficiente).

Reglas de la evidencia:
- "modality_evidence" es una CITA TEXTUAL EXACTA del aviso (máximo 280 caracteres), copiada sin cambiar palabras, o "" si no existe.
- "modality_confidence" va entre 0 y 1 según cuán explícita sea la evidencia.
- "score" (0-100) mide el encaje con palabras clave, términos de inclusión/exclusión, ubicación y sueldo mínimo.
- "red_flags" lista señales de alerta (p. ej. "remoto" sin detalle, sueldo solo comisión, requisitos contradictorios).

Responde SOLO con un objeto JSON, sin texto adicional ni cercas de código:
{"score": 0, "modality": "real_remote|fake_remote|hybrid|onsite|unclear", "modality_evidence": "", "modality_confidence": 0.0, "summary": "2 o 3 frases en español", "matched": ["..."], "missing": ["..."], "red_flags": ["..."]}`;

  const user = `OFERTA
Portal: ${job.portal}
Título: ${job.title}
Empresa: ${job.company}
Ubicación informada: ${job.location ?? '(no informada)'}
Modalidad informada por el aviso: ${job.modality_raw ?? '(no informada)'}
Sueldo informado: ${job.salary_text ?? '(no informado)'}
Etiquetas: ${job.tags.join(', ') || '(ninguna)'}
Descripción:
"""
${promptText(job.description || '(sin descripción)', 6000)}
"""

PREFERENCIAS DEL CANDIDATO
Palabras clave: ${filters.keywords.join(', ') || '(ninguna)'}
Términos de inclusión: ${filters.include_terms.join(', ') || '(ninguno)'}
Términos de exclusión: ${filters.exclude_terms.join(', ') || '(ninguno)'}
Empresas en blacklist: ${filters.blacklist_companies.join(', ') || '(ninguna)'}
Ubicación deseada: ${filters.location ?? '(indiferente)'}
Sueldo mínimo (CLP/mes): ${filters.min_salary ? filters.min_salary : '(no exigido)'}
Modalidad deseada: ${MODALITY_LABEL[filters.modality]}`;

  return { system, user };
}

export function parseEvaluation(text: string): JobEvaluation {
  const obj = (extractJson(text) ?? {}) as Record<string, unknown>;
  const modalityRaw = String(obj.modality ?? obj.verified_modality ?? '').trim() as VerifiedModality;
  const modality: VerifiedModality = VERIFIED_MODALITIES.includes(modalityRaw) ? modalityRaw : 'unclear';
  const scoreNum = Number(obj.score ?? obj.eval_score ?? 0);
  const confNum = Number(obj.modality_confidence ?? 0);
  return {
    score: Math.round(clamp(Number.isFinite(scoreNum) ? scoreNum : 0, 0, 100)),
    modality,
    modality_evidence: truncate(String(obj.modality_evidence ?? '').trim(), 300),
    modality_confidence: clamp(Number.isFinite(confNum) ? confNum : 0, 0, 1),
    summary: truncate(String(obj.summary ?? '').trim(), 600),
    matched: asStringArray(obj.matched).slice(0, 12),
    missing: asStringArray(obj.missing).slice(0, 12),
    red_flags: asStringArray(obj.red_flags ?? obj.redFlags).slice(0, 8),
  };
}

const squash = (s: string) => fold(s).replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Comprueba que la evidencia citada por el modelo exista realmente en el aviso.
 * Si no aparece, intenta localizar una oración literal con la palabra clave de modalidad;
 * si tampoco, deja la evidencia vacía y baja la confianza.
 */
export function groundEvidence(ev: JobEvaluation, job: Pick<Job, 'description' | 'title' | 'modality_raw'>): JobEvaluation {
  const hay = squash([job.title, job.modality_raw ?? '', job.description].join(' '));
  const quote = squash(ev.modality_evidence).replace(/^(\.\.\.|…)+|(\.\.\.|…)+$/g, '').trim();
  if (quote.length >= 8 && hay.includes(quote)) return ev;

  const keywords: Record<VerifiedModality, RegExp[]> = {
    real_remote: [/100\s*%\s*remot\w*/i, /full[\s-]?remote/i, /teletrabajo/i, /remoto total/i, /trabajo remot\w*/i, /remot[oa]\b/i],
    fake_remote: [/presencial/i, /asistir a (la )?oficina/i, /en la oficina/i, /h[ií]brid[oa]/i],
    hybrid: [/h[ií]brid[oa]/i, /\d+\s*d[ií]as? (remot|presencial)/i],
    onsite: [/presencial/i, /en sitio/i, /en oficina/i],
    unclear: [/remot\w*/i],
  };

  for (const re of keywords[ev.modality]) {
    const src = [job.modality_raw ?? '', job.title, job.description].join('\n');
    const m = re.exec(src);
    if (m) {
      const before = src.slice(0, m.index);
      const start = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('. '), before.lastIndexOf('• ')) + 1;
      const rest = src.slice(m.index);
      const endMatch = rest.match(/[.!?\n]/);
      const end = endMatch && endMatch.index !== undefined ? m.index + endMatch.index + 1 : src.length;
      const sentence = truncate(src.slice(start, end).replace(/\s+/g, ' ').trim(), 300);
      if (sentence && hay.includes(squash(sentence).slice(0, 40))) {
        return { ...ev, modality_evidence: sentence, modality_confidence: Math.min(ev.modality_confidence, 0.6) };
      }
    }
  }
  return { ...ev, modality_evidence: '', modality_confidence: Math.min(ev.modality_confidence, 0.35) };
}

// ---------------------------------------------------------------- Agente de búsqueda

export function leadFinderPrompt(req: AgentSearchRequest): PromptPair {
  const system = `Eres un buscador experto de ofertas de empleo. Usas tu herramienta de búsqueda web para encontrar avisos REALES y vigentes, y los devuelves como JSON.

Reglas:
- Debes usar la búsqueda web antes de responder; nunca contestes de memoria.
- Devuelve avisos individuales (la página de una vacante concreta), no listados, portadas de portal ni páginas de resultados de buscadores.
- Prioriza portales de empleo (GetOnBoard, LinkedIn, Computrabajo, BNE, Trabajando.com, Indeed, RemoteOK, We Work Remotely, Himalayas, Remotive), sitios de empresas y ATS (Greenhouse, Lever, Ashby).
- Nunca inventes URLs ni ofertas: usa solo URLs que aparezcan en los resultados de búsqueda.
- Devuelve como máximo ${req.maxLeads} ofertas, ordenadas por afinidad con la búsqueda.
- "modality_hint" debe ser "remoto", "híbrido", "presencial" o "" según lo que indique el resultado.

Responde SOLO con JSON, sin texto adicional ni cercas de código:
{"leads": [{"title": "", "company": "", "url": "https://...", "location": "", "modality_hint": "", "salary_text": "", "published_at": "", "snippet": "1 o 2 frases sobre por qué encaja"}]}`;

  const user = `Encuentra ofertas de empleo para esta búsqueda:
- Palabras clave: ${req.keywords.join(', ')}
- Deben contener alguno de: ${req.include_terms.join(', ') || '(sin requisito)'}
- Descartar si mencionan: ${req.exclude_terms.join(', ') || '(nada que descartar)'}
- Ubicación: ${req.location ?? 'Chile o remoto internacional'}
- Modalidad deseada: ${MODALITY_LABEL[req.modality]}
- Fecha de hoy: ${new Date().toISOString().slice(0, 10)} (prioriza avisos recientes)`;

  return { system, user };
}

const LISTING_HINT = /\/(search|buscar|busqueda|búsqueda|jobs\/?$|empleos\/?$|ofertas\/?$|careers\/?$|trabajos\/?$)/i;

function looksLikeUrlCandidate(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (['www.google.com', 'google.com', 'bing.com', 'www.bing.com', 'duckduckgo.com'].includes(u.hostname)) return false;
  if (u.searchParams.has('q') && u.pathname.length <= 1) return false;
  if (LISTING_HINT.test(u.pathname) && !/[0-9a-f]{6,}|\d{4,}/i.test(u.pathname + u.search)) return false;
  return true;
}

/** Convierte la respuesta JSON del agente en leads validados y deduplicados por URL. */
export function parseLeads(text: string, max: number): AgentLead[] {
  const data = extractJson(text);
  const list: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray((data as Record<string, unknown>)?.leads)
      ? ((data as Record<string, unknown>).leads as unknown[])
      : Array.isArray((data as Record<string, unknown>)?.offers)
        ? ((data as Record<string, unknown>).offers as unknown[])
        : [];
  const out: AgentLead[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const url = canonicalUrl(s(o.url) || s(o.link));
    const title = s(o.title) || s(o.position);
    if (!url || !title || !looksLikeUrlCandidate(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({
      title: truncate(title, 200),
      company: truncate(s(o.company) || s(o.company_name) || 'Empresa no informada', 120),
      url,
      location: s(o.location) || null,
      modality_hint: s(o.modality_hint) || null,
      salary_text: s(o.salary_text) || null,
      published_at: s(o.published_at) || null,
      snippet: truncate(s(o.snippet) || s(o.description) || '', 600) || null,
    });
    if (out.length >= max) break;
  }
  return out;
}

/** Paso 1 del pipeline genérico (LLM + herramienta de búsqueda): proponer consultas web. */
export function queriesPrompt(req: AgentSearchRequest): PromptPair {
  const system = `Eres un estratega de búsqueda de empleo. Propones consultas cortas para un buscador web que encontrarán avisos de empleo reales.
Devuelve SOLO JSON: {"queries": ["...", "..."]}. Entre 3 y 4 consultas, en el idioma de los portales locales (español para Chile, inglés para portales remotos globales). Incluye como mucho una consulta con site: por portal relevante. No expliques nada.`;
  const user = `Palabras clave: ${req.keywords.join(', ')}
Términos que deben aparecer: ${req.include_terms.join(', ') || '(sin requisito)'}
Términos a evitar: ${req.exclude_terms.join(', ') || '(ninguno)'}
Ubicación: ${req.location ?? 'Chile y remoto'}
Modalidad: ${MODALITY_LABEL[req.modality]}
Fecha: ${new Date().toISOString().slice(0, 10)}`;
  return { system, user };
}

export function parseQueries(text: string): string[] {
  try {
    const data = extractJson(text) as Record<string, unknown> | unknown[];
    const arr = Array.isArray(data) ? data : (data as Record<string, unknown>)?.queries;
    return asStringArray(arr).slice(0, 5).map((q) => truncate(q, 200));
  } catch {
    return [];
  }
}

/** Paso 3 del pipeline genérico: extraer leads a partir de resultados de búsqueda crudos. */
export function extractLeadsPrompt(results: WebResult[], req: AgentSearchRequest): PromptPair {
  const system = `Recibes resultados de un buscador web (título, URL y resumen). Extrae SOLO ofertas de empleo reales que sean avisos individuales de una vacante.
- Copia la URL EXACTAMENTE como aparece en los resultados; nunca inventes ni modifiques URLs.
- Descarta listados, portadas de portal, notas de prensa y páginas de resultados.
- Descarta ofertas que mencionen los términos a evitar.
- Máximo ${req.maxLeads} ofertas.
Responde SOLO con JSON: {"leads": [{"title": "", "company": "", "url": "https://...", "location": "", "modality_hint": "", "salary_text": "", "published_at": "", "snippet": ""}]}`;
  const lines = results.map((r, i) => `${i + 1}. ${truncate(r.title, 140)}\n   ${r.url}\n   ${truncate(r.snippet.replace(/\s+/g, ' '), 280)}`);
  const user = `RESULTADOS DE BÚSQUEDA (${results.length}):
${lines.join('\n')}

Búsqueda original: ${req.keywords.join(', ')} · ${MODALITY_LABEL[req.modality]} · ${req.location ?? 'Chile o remoto'}
Términos a evitar: ${req.exclude_terms.join(', ') || '(ninguno)'}`;
  return { system, user };
}

// ---------------------------------------------------------------- Adaptación de CV

export function tailoringPrompt(profile: CvProfileData, job: Job): PromptPair {
  const system = `Eres un especialista en optimización de CV para sistemas ATS. Adaptas el CV del candidato a una oferta concreta SIN inventar experiencia, empresas, cargos, fechas, títulos ni habilidades.

Reglas:
- Reescribe el resumen profesional y las viñetas de experiencia usando el vocabulario de la oferta, pero solo con hechos que ya estén en el CV.
- "experience" debe conservar el mismo número de puestos y el mismo orden que el CV base; misma empresa, cargo y período.
- Puedes mencionar una tecnología o palabra clave de la oferta solo si ya aparece en el CV del candidato. Si la oferta pide algo que el candidato no tiene, anótalo en "gaps".
- "skills_order" reordena las habilidades existentes priorizando las más relevantes para la oferta.
- "notes" resume en 1 o 2 frases los cambios principales.

Responde SOLO con JSON, sin texto adicional ni cercas de código:
{"summary": "...", "experience": [{"role": "...", "company": "...", "period": "...", "bullets": ["..."]}], "skills_order": ["..."], "keywords_added": ["..."], "gaps": ["..."], "notes": "..."}`;

  const cv = {
    full_name: profile.full_name,
    headline: profile.headline,
    summary: profile.summary,
    skills: profile.skills,
    experience: profile.experience,
    education: profile.education,
  };
  const user = `CV BASE (JSON):
${promptText(JSON.stringify(cv, null, 1), 7000)}

OFERTA
Título: ${job.title}
Empresa: ${job.company}
Descripción:
"""
${promptText(job.description || '(sin descripción)', 5000)}
"""`;
  return { system, user };
}

export function parseProposal(text: string, base: CvProfileData): CvProposalData {
  return normalizeCvProposal(extractJson(text), base);
}
