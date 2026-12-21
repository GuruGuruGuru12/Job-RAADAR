//! Cliente de Google Gemini (generateContent) con grounding de Google Search.

import type {
  AgentLead,
  AgentSearchRequest,
  ChatMessage,
  ChatOptions,
  ChatResult,
  ProviderConfig,
} from '../types.ts';
import { leadFinderPrompt, parseLeads } from '../ai/prompts.ts';
import { httpJson, joinUrl } from './http.ts';
import { getPreset } from './presets.ts';
import type { ClientDeps, LlmClient, VerifyResult } from './types.ts';

const CHAT_TIMEOUT_MS = 90_000;
const SEARCH_TIMEOUT_MS = 180_000;

interface GeminiPart {
  text?: string;
}

export function geminiText(data: unknown): string {
  const d = (data ?? {}) as Record<string, unknown>;
  const cand = (Array.isArray(d.candidates) ? d.candidates[0] : undefined) as Record<string, unknown> | undefined;
  const content = cand?.content as { parts?: GeminiPart[] } | undefined;
  return (content?.parts ?? [])
    .map((p) => (typeof p?.text === 'string' ? p.text : ''))
    .join('')
    .trim();
}

export class GeminiClient implements LlmClient {
  protected readonly cfg: ProviderConfig;
  protected readonly deps: ClientDeps;

  constructor(cfg: ProviderConfig, deps: ClientDeps = {}) {
    this.cfg = cfg;
    this.deps = deps;
  }

  get id(): string {
    return 'gemini';
  }

  get label(): string {
    return 'Google Gemini';
  }

  get model(): string {
    return this.cfg.model.trim().replace(/^models\//, '');
  }

  protected get baseUrl(): string {
    return (this.cfg.baseUrl || getPreset('gemini').defaultBaseUrl).trim().replace(/\/+$/, '');
  }

  protected headers(): Record<string, string> {
    return { 'x-goog-api-key': this.cfg.apiKey.trim() };
  }

  protected requireModel(): string {
    if (!this.model) throw new Error('Configura un modelo de Gemini (p. ej. «gemini-2.5-flash»).');
    return this.model;
  }

  protected async generate(body: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const model = this.requireModel();
    const { data } = await httpJson(joinUrl(this.baseUrl, `/models/${encodeURIComponent(model)}:generateContent`), {
      headers: this.headers(),
      body,
      timeoutMs,
      signal,
      fetchImpl: this.deps.fetchImpl,
    });
    const d = (data ?? {}) as Record<string, unknown>;
    if (!geminiText(d)) {
      const fb = d.promptFeedback as Record<string, unknown> | undefined;
      const cand = (Array.isArray(d.candidates) ? d.candidates[0] : undefined) as Record<string, unknown> | undefined;
      const block = fb?.blockReason ?? cand?.finishReason;
      throw new Error(`Gemini respondió sin texto${block ? ` (motivo: ${String(block)})` : ''}`);
    }
    return d;
  }

  async chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResult> {
    const system = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
    if (contents.length === 0 || contents[0].role !== 'user') contents.unshift({ role: 'user', parts: [{ text: '(continúa)' }] });

    const generationConfig: Record<string, unknown> = {};
    if (opts.temperature !== undefined) generationConfig.temperature = opts.temperature;
    if (opts.maxTokens !== undefined) generationConfig.maxOutputTokens = opts.maxTokens;
    if (opts.json) generationConfig.responseMimeType = 'application/json';

    const body: Record<string, unknown> = { contents };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;

    const d = await this.generate(body, opts.timeoutMs ?? CHAT_TIMEOUT_MS, opts.signal);
    const usage = (d.usageMetadata ?? {}) as Record<string, unknown>;
    return {
      text: geminiText(d),
      model: typeof d.modelVersion === 'string' && d.modelVersion ? d.modelVersion : this.model,
      usage: {
        input: typeof usage.promptTokenCount === 'number' ? usage.promptTokenCount : undefined,
        output: typeof usage.candidatesTokenCount === 'number' ? usage.candidatesTokenCount : undefined,
      },
    };
  }

  async listModels(): Promise<string[]> {
    const { data } = await httpJson(joinUrl(this.baseUrl, '/models?pageSize=200'), {
      headers: this.headers(),
      timeoutMs: 20_000,
      fetchImpl: this.deps.fetchImpl,
    });
    const list = Array.isArray((data as Record<string, unknown>)?.models)
      ? ((data as Record<string, unknown>).models as Record<string, unknown>[])
      : [];
    return list
      .filter((m) => {
        const methods = Array.isArray(m.supportedGenerationMethods) ? (m.supportedGenerationMethods as string[]) : [];
        return methods.length === 0 || methods.includes('generateContent');
      })
      .map((m) => String(m.name ?? '').replace(/^models\//, ''))
      .filter(Boolean);
  }

  async verify(): Promise<VerifyResult> {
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
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Búsqueda nativa: grounding con Google Search durante la generación. */
  async searchLeads(req: AgentSearchRequest): Promise<AgentLead[]> {
    const { system, user } = leadFinderPrompt({ ...req, maxLeads: Math.min(req.maxLeads, 10) });
    const base: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { responseMimeType: 'application/json' },
    };
    let d: Record<string, unknown>;
    try {
      d = await this.generate({ ...base, tools: [{ google_search: {} }] }, SEARCH_TIMEOUT_MS, req.signal);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // Modelos anteriores a 2.0 usan google_search_retrieval.
      if (/HTTP 400/.test(msg) && /google_search|tool/i.test(msg)) {
        d = await this.generate({ ...base, tools: [{ google_search_retrieval: {} }] }, SEARCH_TIMEOUT_MS, req.signal);
      } else {
        throw e;
      }
    }
    return parseLeads(geminiText(d), req.maxLeads);
  }
}
