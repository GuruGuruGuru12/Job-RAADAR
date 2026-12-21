//! Clientes compatibles con OpenAI: /chat/completions (genérico) y /responses (OpenAI y xAI).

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
import { promptText } from '../util.ts';
import { httpJson, joinUrl } from './http.ts';
import { getPreset } from './presets.ts';
import type { ClientDeps, LlmClient, VerifyResult } from './types.ts';

const CHAT_TIMEOUT_MS = 90_000;
const SEARCH_TIMEOUT_MS = 180_000;

interface ChatChoice {
  message?: { content?: unknown; annotations?: unknown };
  finish_reason?: string;
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const p = part as Record<string, unknown>;
          return typeof p.text === 'string' ? p.text : typeof p.content === 'string' ? p.content : '';
        }
        return '';
      })
      .join('');
  }
  return '';
}

/** Extrae texto y uso de una respuesta /chat/completions (formato OpenAI). */
export function parseChatCompletion(data: unknown, fallbackModel: string): ChatResult {
  const d = (data ?? {}) as Record<string, unknown>;
  const choice = (Array.isArray(d.choices) ? d.choices[0] : undefined) as ChatChoice | undefined;
  const text = contentToText(choice?.message?.content);
  if (!text) {
    const err = d.error as Record<string, unknown> | string | undefined;
    const msg = typeof err === 'string' ? err : (err?.message as string | undefined);
    throw new Error(`El proveedor respondió sin texto${msg ? `: ${msg}` : ''}`);
  }
  const usage = (d.usage ?? {}) as Record<string, unknown>;
  return {
    text,
    model: typeof d.model === 'string' && d.model ? d.model : fallbackModel,
    usage: {
      input: typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : undefined,
      output: typeof usage.completion_tokens === 'number' ? usage.completion_tokens : undefined,
    },
  };
}

/** Cliente para cualquier servidor compatible con OpenAI (/chat/completions). */
export class OpenAiCompatibleClient implements LlmClient {
  protected readonly cfg: ProviderConfig;
  protected readonly deps: ClientDeps;

  constructor(cfg: ProviderConfig, deps: ClientDeps = {}) {
    this.cfg = cfg;
    this.deps = deps;
  }

  get id(): string {
    return this.cfg.id;
  }

  get label(): string {
    return getPreset(this.cfg.id).label;
  }

  get model(): string {
    return this.cfg.model.trim() || getPreset(this.cfg.id).defaultModel || 'auto';
  }

  protected get baseUrl(): string {
    return (this.cfg.baseUrl || getPreset(this.cfg.id).defaultBaseUrl).trim().replace(/\/+$/, '');
  }

  protected headers(): Record<string, string> {
    const h: Record<string, string> = {};
    if (this.cfg.apiKey.trim()) h.Authorization = `Bearer ${this.cfg.apiKey.trim()}`;
    if (this.cfg.kind === 'openrouter') {
      h['HTTP-Referer'] = 'https://github.com/GuruGuruGuru12/Job-RAADAR';
      h['X-Title'] = 'cl-job-radar';
    }
    return h;
  }

  async chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResult> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      stream: false,
    };
    if (opts.temperature !== undefined) body.temperature = opts.temperature;
    if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens;
    // Algunos servidores (Ollama, gateways) ignoran response_format; los que lo soportan lo agradecen.
    if (opts.json) body.response_format = { type: 'json_object' };

    const { data } = await httpJson(joinUrl(this.baseUrl, '/chat/completions'), {
      headers: this.headers(),
      body,
      timeoutMs: opts.timeoutMs ?? CHAT_TIMEOUT_MS,
      signal: opts.signal,
      fetchImpl: this.deps.fetchImpl,
    });
    return parseChatCompletion(data, this.model);
  }

  async listModels(): Promise<string[]> {
    const { data } = await httpJson(joinUrl(this.baseUrl, '/models'), {
      headers: this.headers(),
      timeoutMs: 20_000,
      fetchImpl: this.deps.fetchImpl,
    });
    const list = Array.isArray((data as Record<string, unknown>)?.data)
      ? ((data as Record<string, unknown>).data as unknown[])
      : Array.isArray(data)
        ? (data as unknown[])
        : [];
    return list
      .map((m) => (typeof m === 'string' ? m : String((m as Record<string, unknown>)?.id ?? '')))
      .filter(Boolean);
  }

  async verify(): Promise<VerifyResult> {
    const started = Date.now();
    try {
      const models = await this.listModels();
      const latencyMs = Date.now() - started;
      const wanted = this.model;
      const modelOk = wanted === 'auto' || models.length === 0 || models.includes(wanted);
      return {
        ok: true,
        latencyMs,
        models,
        detail: modelOk
          ? `Conexión correcta · ${models.length} modelos disponibles`
          : `Conexión correcta, pero «${wanted}» no aparece entre los ${models.length} modelos del servidor`,
      };
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  }
}

/** OpenRouter: chat compatible OpenAI y búsqueda web con el plugin :online. */
export class OpenRouterClient extends OpenAiCompatibleClient {
  override get label(): string {
    return 'OpenRouter';
  }

  async searchLeads(req: AgentSearchRequest): Promise<AgentLead[]> {
    const baseModel = this.cfg.model.trim();
    if (!baseModel) throw new Error('OpenRouter necesita un modelo (p. ej. «openai/gpt-4o-mini» o similar con soporte de plugins).');
    const model = /:online$/.test(baseModel) ? baseModel : `${baseModel}:online`;
    const { system, user } = leadFinderPrompt({ ...req, maxLeads: Math.min(req.maxLeads, 10) });
    const { data } = await httpJson(joinUrl(this.baseUrl, '/chat/completions'), {
      headers: this.headers(),
      body: {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        stream: false,
        plugins: [{ id: 'web' }],
      },
      timeoutMs: SEARCH_TIMEOUT_MS,
      signal: req.signal,
      fetchImpl: this.deps.fetchImpl,
    });
    const result = parseChatCompletion(data, model);
    return parseLeads(result.text, req.maxLeads);
  }

  /** Búsqueda cruda vía el plugin web: las citas vienen en message.annotations. */
  async webSearch(req: WebSearchRequest): Promise<WebResult[]> {
    const baseModel = this.cfg.model.trim();
    if (!baseModel) throw new Error('OpenRouter necesita un modelo configurado para buscar en la web.');
    const model = /:online$/.test(baseModel) ? baseModel : `${baseModel}:online`;
    const { data } = await httpJson(joinUrl(this.baseUrl, '/chat/completions'), {
      headers: this.headers(),
      body: {
        model,
        messages: [
          {
            role: 'user',
            content: `Busca en la web: ${req.query}. Responde en una lista con título, URL y un resumen de una línea por resultado.`,
          },
        ],
        stream: false,
        plugins: [{ id: 'web' }],
      },
      timeoutMs: SEARCH_TIMEOUT_MS,
      signal: req.signal,
      fetchImpl: this.deps.fetchImpl,
    });
    const choice = ((data as Record<string, unknown>).choices as ChatChoice[] | undefined)?.[0];
    const ann = choice?.message?.annotations;
    const out: WebResult[] = [];
    if (Array.isArray(ann)) {
      for (const a of ann) {
        const c = (a as Record<string, unknown>)?.url_citation as Record<string, unknown> | undefined;
        if (c && typeof c.url === 'string') {
          out.push({
            title: String(c.title ?? c.url),
            url: c.url,
            snippet: promptText(String(c.content ?? ''), 400),
            source: 'openrouter',
          });
        }
      }
    }
    return out.slice(0, req.maxResults ?? 8);
  }
}

// ---------------------------------------------------------------- API Responses

export interface ResponsesTool {
  type: string;
  [key: string]: unknown;
}

interface ResponsesOutputItem {
  type?: string;
  text?: string;
  content?: { type?: string; text?: string }[];
}

/** Extrae el texto de una respuesta de la API Responses (OpenAI y xAI). */
export function parseResponsesOutput(data: unknown): string {
  const d = (data ?? {}) as Record<string, unknown>;
  const parts: string[] = [];
  if (Array.isArray(d.output)) {
    for (const item of d.output as ResponsesOutputItem[]) {
      if (!item) continue;
      if (typeof item.text === 'string' && item.type === 'output_text') parts.push(item.text);
      if (Array.isArray(item.content)) {
        for (const c of item.content) {
          if (c && typeof c.text === 'string' && (c.type === 'output_text' || c.type === 'text' || !c.type)) {
            parts.push(c.text);
          }
        }
      }
    }
  }
  if (parts.length === 0 && typeof d.output_text === 'string') parts.push(d.output_text);
  return parts.join('\n').trim();
}

/** Cliente sobre la API Responses: OpenAI (web_search) y xAI (web_search). */
export class ResponsesClient implements LlmClient {
  protected readonly cfg: ProviderConfig;
  protected readonly deps: ClientDeps;

  constructor(cfg: ProviderConfig, deps: ClientDeps = {}) {
    this.cfg = cfg;
    this.deps = deps;
  }

  get id(): string {
    return this.cfg.id;
  }

  get label(): string {
    return getPreset(this.cfg.id).label;
  }

  get model(): string {
    return this.cfg.model.trim();
  }

  protected get baseUrl(): string {
    return (this.cfg.baseUrl || getPreset(this.cfg.id).defaultBaseUrl).trim().replace(/\/+$/, '');
  }

  protected headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.cfg.apiKey.trim()}` };
  }

  protected webTools(): ResponsesTool[] {
    return [{ type: 'web_search' }];
  }

  protected requireModel(): string {
    if (!this.model) throw new Error(`Configura un modelo de ${this.label} en Configuración IA.`);
    return this.model;
  }

  protected async respond(body: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<{ text: string; raw: Record<string, unknown>; model: string }> {
    const { data } = await httpJson(joinUrl(this.baseUrl, '/responses'), {
      headers: this.headers(),
      body,
      timeoutMs,
      signal,
      fetchImpl: this.deps.fetchImpl,
    });
    const raw = (data ?? {}) as Record<string, unknown>;
    const text = parseResponsesOutput(raw);
    if (!text) {
      const err = raw.error as Record<string, unknown> | string | undefined;
      const msg = typeof err === 'string' ? err : (err?.message as string | undefined);
      throw new Error(`El proveedor respondió sin texto${msg ? `: ${msg}` : ''}`);
    }
    const model = typeof raw.model === 'string' && raw.model ? raw.model : String(body.model ?? '');
    return { text, raw, model };
  }

  async chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResult> {
    const model = this.requireModel();
    const system = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const input = messages
      .filter((m) => m.role !== 'system')
      .map((m) => `${m.role === 'assistant' ? 'Asistente' : 'Usuario'}: ${m.content}`)
      .join('\n\n');
    const body: Record<string, unknown> = { model, input: input || ' ' };
    if (system) body.instructions = system;
    if (opts.maxTokens !== undefined) body.max_output_tokens = opts.maxTokens;
    const { text, raw, model: used } = await this.respond(body, opts.timeoutMs ?? CHAT_TIMEOUT_MS, opts.signal);
    const usage = (raw.usage ?? {}) as Record<string, unknown>;
    return {
      text,
      model: used,
      usage: {
        input: typeof usage.input_tokens === 'number' ? usage.input_tokens : undefined,
        output: typeof usage.output_tokens === 'number' ? usage.output_tokens : undefined,
      },
    };
  }

  async listModels(): Promise<string[]> {
    const { data } = await httpJson(joinUrl(this.baseUrl, '/models'), {
      headers: this.headers(),
      timeoutMs: 20_000,
      fetchImpl: this.deps.fetchImpl,
    });
    const d = data as Record<string, unknown>;
    const list = Array.isArray(d?.data) ? (d.data as unknown[]) : Array.isArray(data) ? (data as unknown[]) : [];
    return list
      .map((m) => (typeof m === 'string' ? m : String((m as Record<string, unknown>)?.id ?? '')))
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

  async searchLeads(req: AgentSearchRequest): Promise<AgentLead[]> {
    const model = this.requireModel();
    const { system, user } = leadFinderPrompt({ ...req, maxLeads: Math.min(req.maxLeads, 10) });
    const { text } = await this.respond(
      { model, instructions: system, input: user, tools: this.webTools(), tool_choice: 'auto' },
      SEARCH_TIMEOUT_MS,
      req.signal,
    );
    return parseLeads(text, req.maxLeads);
  }
}
