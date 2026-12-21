//! Cliente de Perplexity: chat con búsqueda web (Sonar) y Search API para resultados crudos.

import type {
  AgentLead,
  AgentSearchRequest,
  ChatMessage,
  ChatOptions,
  ChatResult,
  ProviderConfig,
  WebResult,
  WebSearchRequest,
} from '../types.ts';
import { leadFinderPrompt, parseLeads } from '../ai/prompts.ts';
import { stripHtml, toIsoDate, truncate } from '../util.ts';
import { HttpError, httpJson, joinUrl } from './http.ts';
import { OpenAiCompatibleClient } from './openai.ts';
import { getPreset } from './presets.ts';
import type { VerifyResult } from './types.ts';

const SEARCH_TIMEOUT_MS = 180_000;

export class PerplexityClient extends OpenAiCompatibleClient {
  override get label(): string {
    return getPreset('perplexity').label;
  }

  /** Search API: resultados web con citas, sin generación de texto. */
  async webSearch(req: WebSearchRequest): Promise<WebResult[]> {
    const { data } = await httpJson(joinUrl(this.baseUrl, '/search'), {
      headers: this.headers(),
      body: { query: req.query, max_results: Math.min(req.maxResults ?? 8, 20) },
      timeoutMs: 60_000,
      signal: req.signal,
      fetchImpl: this.deps.fetchImpl,
    });
    const list = Array.isArray((data as Record<string, unknown>)?.results)
      ? ((data as Record<string, unknown>).results as Record<string, unknown>[])
      : [];
    return list
      .map((r) => ({
        title: truncate(stripHtml(String(r.title ?? r.url ?? '')), 200),
        url: String(r.url ?? ''),
        snippet: truncate(stripHtml(String(r.snippet ?? r.text ?? '')), 600),
        published_at: toIsoDate(r.date ?? r.last_updated),
        source: 'perplexity',
      }))
      .filter((r) => r.url && r.title);
  }

  /** Sonar busca en la web por sí solo: basta con pedirle los leads en JSON. */
  async searchLeads(req: AgentSearchRequest): Promise<AgentLead[]> {
    const { system, user } = leadFinderPrompt({ ...req, maxLeads: Math.min(req.maxLeads, 10) });
    const res = await this.chat(
      [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      { timeoutMs: SEARCH_TIMEOUT_MS, signal: req.signal },
    );
    return parseLeads(res.text, req.maxLeads);
  }

  override async verify(): Promise<VerifyResult> {
    const started = Date.now();
    try {
      const models = await this.listModels();
      const latencyMs = Date.now() - started;
      const wanted = this.model;
      const modelOk = !wanted || models.length === 0 || models.includes(wanted);
      return {
        ok: true,
        latencyMs,
        models,
        detail: modelOk
          ? `Conexión correcta · ${models.length} modelos disponibles`
          : `Conexión correcta, pero «${wanted}» no aparece entre los modelos disponibles`,
      };
    } catch (e) {
      if (!(e instanceof HttpError && (e.status === 404 || e.status === 405))) {
        return { ok: false, detail: e instanceof Error ? e.message : String(e) };
      }
    }
    // Sin endpoint /models: se comprueba con una petición mínima de chat.
    try {
      const messages: ChatMessage[] = [{ role: 'user', content: 'Responde solo: ok' }];
      const opts: ChatOptions = { maxTokens: 5, timeoutMs: 30_000 };
      const res = await this.chat(messages, opts);
      return { ok: true, latencyMs: Date.now() - started, detail: `Conexión correcta (chat con ${res.model})` };
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  }
}
