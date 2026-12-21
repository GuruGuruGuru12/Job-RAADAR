//! Cliente de Anthropic (API Messages): chat, modelos y búsqueda web nativa (web_search).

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

const ANTHROPIC_VERSION = '2023-06-01';
const CHAT_TIMEOUT_MS = 90_000;
const SEARCH_TIMEOUT_MS = 180_000;
const MAX_TOKENS = 4096;
/** Versiones de la herramienta de búsqueda: la primera disponible y la más reciente. */
const WEB_SEARCH_TOOLS = ['web_search_20250305', 'web_search_20260209'];

interface ContentBlock {
  type?: string;
  text?: string;
}

export function anthropicText(data: unknown): { text: string; stopReason: string } {
  const d = (data ?? {}) as Record<string, unknown>;
  const blocks = Array.isArray(d.content) ? (d.content as ContentBlock[]) : [];
  const text = blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n')
    .trim();
  return { text, stopReason: typeof d.stop_reason === 'string' ? d.stop_reason : '' };
}

export class AnthropicClient implements LlmClient {
  protected readonly cfg: ProviderConfig;
  protected readonly deps: ClientDeps;

  constructor(cfg: ProviderConfig, deps: ClientDeps = {}) {
    this.cfg = cfg;
    this.deps = deps;
  }

  get id(): string {
    return 'anthropic';
  }

  get label(): string {
    return 'Anthropic (Claude)';
  }

  get model(): string {
    return this.cfg.model.trim();
  }

  protected get baseUrl(): string {
    return (this.cfg.baseUrl || getPreset('anthropic').defaultBaseUrl).trim().replace(/\/+$/, '');
  }

  protected headers(): Record<string, string> {
    return {
      'x-api-key': this.cfg.apiKey.trim(),
      'anthropic-version': ANTHROPIC_VERSION,
    };
  }

  protected requireModel(): string {
    if (!this.model) throw new Error('Configura un modelo de Anthropic (p. ej. «claude-sonnet-4-5» o el que liste /v1/models).');
    return this.model;
  }

  protected buildBody(messages: ChatMessage[]): Record<string, unknown> {
    const system = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const turns = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
    if (turns.length === 0 || turns[0].role !== 'user') turns.unshift({ role: 'user', content: '(continúa)' });
    const body: Record<string, unknown> = { model: this.model, max_tokens: MAX_TOKENS, messages: turns };
    if (system) body.system = system;
    return body;
  }

  async chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResult> {
    const body = this.buildBody(messages);
    if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens;
    if (opts.temperature !== undefined) body.temperature = opts.temperature;
    const { data } = await httpJson(joinUrl(this.baseUrl, '/v1/messages'), {
      headers: this.headers(),
      body,
      timeoutMs: opts.timeoutMs ?? CHAT_TIMEOUT_MS,
      signal: opts.signal,
      fetchImpl: this.deps.fetchImpl,
    });
    const { text } = anthropicText(data);
    if (!text) throw new Error('Anthropic respondió sin texto');
    const d = data as Record<string, unknown>;
    const usage = (d.usage ?? {}) as Record<string, unknown>;
    return {
      text,
      model: typeof d.model === 'string' && d.model ? d.model : this.model,
      usage: {
        input: typeof usage.input_tokens === 'number' ? usage.input_tokens : undefined,
        output: typeof usage.output_tokens === 'number' ? usage.output_tokens : undefined,
      },
    };
  }

  async listModels(): Promise<string[]> {
    const { data } = await httpJson(joinUrl(this.baseUrl, '/v1/models?limit=200'), {
      headers: this.headers(),
      timeoutMs: 20_000,
      fetchImpl: this.deps.fetchImpl,
    });
    const list = Array.isArray((data as Record<string, unknown>)?.data)
      ? ((data as Record<string, unknown>).data as unknown[])
      : [];
    return list.map((m) => String((m as Record<string, unknown>)?.id ?? '')).filter(Boolean);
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

  /** Búsqueda nativa: la herramienta web_search del servidor se ejecuta dentro de la misma llamada. */
  async searchLeads(req: AgentSearchRequest): Promise<AgentLead[]> {
    const model = this.requireModel();
    const { system, user } = leadFinderPrompt({ ...req, maxLeads: Math.min(req.maxLeads, 10) });
    let lastError: unknown = null;
    for (const toolType of WEB_SEARCH_TOOLS) {
      const tool = { type: toolType, name: 'web_search', max_uses: 4 };
      const messages: Record<string, unknown>[] = [{ role: 'user', content: user }];
      try {
        // pause_turn: el bucle del servidor se detuvo; se reenvía la conversación para continuar.
        for (let round = 0; round < 4; round++) {
          const { data } = await httpJson(joinUrl(this.baseUrl, '/v1/messages'), {
            headers: this.headers(),
            body: { model, max_tokens: MAX_TOKENS, system, messages, tools: [tool] },
            timeoutMs: SEARCH_TIMEOUT_MS,
            signal: req.signal,
            fetchImpl: this.deps.fetchImpl,
          });
          const { text, stopReason } = anthropicText(data);
          if (stopReason === 'pause_turn') {
            const content = (data as Record<string, unknown>).content;
            messages.push({ role: 'assistant', content });
            messages.push({ role: 'user', content: 'Continúa y entrega el JSON final.' });
            continue;
          }
          return parseLeads(text, req.maxLeads);
        }
        throw new Error('Anthropic no terminó la búsqueda tras varias continuaciones');
      } catch (e) {
        lastError = e;
        // Solo se prueba la siguiente versión de la herramienta si el proveedor la rechazó por tipo inválido.
        const msg = e instanceof Error ? e.message : String(e);
        if (!/HTTP 400/.test(msg) || !/web_search/.test(msg)) break;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}
