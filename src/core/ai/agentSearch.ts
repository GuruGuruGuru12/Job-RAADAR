//! Agente de búsqueda web: descubre ofertas fuera de los portales estructurados.
//!
//! Dos caminos:
//!  1. Búsqueda nativa del proveedor (OpenAI/xAI Responses, Anthropic, Gemini, Perplexity, OpenRouter :online).
//!  2. Pipeline genérico: el LLM propone consultas → herramienta de búsqueda (Tavily/Exa/Brave o la del
//!     proveedor) → el LLM extrae ofertas individuales de los resultados.

import type { AgentLead, AgentSearchRequest, WebResult } from '../types.ts';
import { extractApiError, type SearchTool } from '../providers/index.ts';
import type { LlmClient } from '../providers/types.ts';
import { extractLeadsPrompt, parseLeads, parseQueries, queriesPrompt } from './prompts.ts';
import { canonicalUrl, fold } from '../util.ts';
import { matchesAnyKeyword } from '../keywords.ts';

export interface AgentSearchDeps {
  client: LlmClient;
  searchTool?: SearchTool | null;
  log?: (line: string) => void;
}

export interface AgentSearchOutcome {
  leads: AgentLead[];
  errors: string[];
  via: 'native' | 'pipeline' | 'none';
}

function dedupeResults(results: WebResult[]): WebResult[] {
  const seen = new Set<string>();
  const out: WebResult[] = [];
  for (const r of results) {
    const url = canonicalUrl(r.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(r);
  }
  return out;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : extractApiError(e, String(e));
}

/** Filtra los leads por palabras clave y validez mínima antes de que entren al pipeline normal. */
export function filterLeads(leads: AgentLead[], req: AgentSearchRequest): AgentLead[] {
  const kw = req.keywords;
  return leads.filter((l) => {
    const hay = fold([l.title, l.company, l.snippet ?? '', l.location ?? ''].join('\n'));
    return matchesAnyKeyword(hay, kw);
  });
}

export async function runAgentSearch(req: AgentSearchRequest, deps: AgentSearchDeps): Promise<AgentSearchOutcome> {
  const { client, searchTool } = deps;
  const errors: string[] = [];
  const log = deps.log ?? (() => {});
  const ask: AgentSearchRequest = { ...req, maxLeads: Math.max(1, Math.min(req.maxLeads, 12)) };

  if (client.searchLeads) {
    try {
      const leads = await client.searchLeads(ask);
      log(`[agente] búsqueda nativa con ${client.label}: ${leads.length} leads`);
      return { leads: filterLeads(leads, ask), errors, via: 'native' };
    } catch (e) {
      errors.push(`agente (${client.label}): ${errMsg(e)}`);
      log(`[agente] la búsqueda nativa falló: ${errMsg(e)}`);
      // Si no hay con qué continuar, se informa el error.
      if (!searchTool && !client.webSearch) return { leads: [], errors, via: 'none' };
    }
  }

  const webSearch = client.webSearch ? client.webSearch.bind(client) : searchTool ? searchTool.search.bind(searchTool) : null;
  if (!webSearch) {
    errors.push(
      `${client.label} no tiene búsqueda web nativa y no hay herramienta de búsqueda configurada (Tavily, Exa o Brave).`,
    );
    return { leads: [], errors, via: 'none' };
  }

  try {
    // 1) Consultas propuestas por el LLM.
    const qPrompt = queriesPrompt(ask);
    let queries: string[] = [];
    try {
      const qRes = await client.chat(
        [
          { role: 'system', content: qPrompt.system },
          { role: 'user', content: qPrompt.user },
        ],
        { json: true, temperature: 0.2, maxTokens: 400, signal: req.signal },
      );
      queries = parseQueries(qRes.text);
    } catch (e) {
      errors.push(`consulta al modelo: ${errMsg(e)}`);
    }
    if (queries.length === 0) {
      // Plan B sin LLM: consultas directas.
      const base = ask.keywords.slice(0, 2).join(' ');
      queries = [`${base} ofertas de empleo ${new Date().getFullYear()}`, `${base} remote job`];
    }
    log(`[agente] ${queries.length} consulta(s): ${queries.join(' | ')}`);

    // 2) Búsqueda web.
    const found: WebResult[] = [];
    for (const q of queries) {
      try {
        const res = await webSearch({ query: q, maxResults: 8, signal: req.signal });
        found.push(...res);
      } catch (e) {
        errors.push(`búsqueda «${q}»: ${errMsg(e)}`);
      }
    }
    const results = dedupeResults(found).slice(0, 24);
    log(`[agente] ${results.length} resultados web únicos`);
    if (results.length === 0) return { leads: [], errors, via: 'pipeline' };

    // 3) Extracción de ofertas individuales.
    const ePrompt = extractLeadsPrompt(results, ask);
    const eRes = await client.chat(
      [
        { role: 'system', content: ePrompt.system },
        { role: 'user', content: ePrompt.user },
      ],
      { json: true, temperature: 0, maxTokens: 1800, signal: req.signal },
    );
    const leads = parseLeads(eRes.text, ask.maxLeads).filter((l) =>
      results.some((r) => canonicalUrl(r.url) === canonicalUrl(l.url)),
    );
    log(`[agente] ${leads.length} ofertas extraídas`);
    return { leads: filterLeads(leads, ask), errors, via: 'pipeline' };
  } catch (e) {
    errors.push(`agente: ${errMsg(e)}`);
    return { leads: [], errors, via: 'none' };
  }
}
