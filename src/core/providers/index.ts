//! Factoría de clientes de IA y utilidades de configuración de proveedores.

import type { ProviderConfig, ProviderId, ProviderKind } from '../types.ts';
import { AnthropicClient } from './anthropic.ts';
import { GeminiClient } from './gemini.ts';
import { OpenRouterClient, OpenAiCompatibleClient, ResponsesClient } from './openai.ts';
import { PerplexityClient } from './perplexity.ts';
import { getPreset, PROVIDER_PRESETS } from './presets.ts';
import type { ClientDeps, LlmClient } from './types.ts';

export { AnthropicClient } from './anthropic.ts';
export { GeminiClient } from './gemini.ts';
export { OpenAiCompatibleClient, OpenRouterClient, ResponsesClient, parseChatCompletion, parseResponsesOutput } from './openai.ts';
export { PerplexityClient } from './perplexity.ts';
export { HttpError, httpJson, joinUrl, extractApiError } from './http.ts';
export type { FetchLike } from './http.ts';
export { PROVIDER_PRESETS, SEARCH_TOOL_PRESETS, DEFAULT_PROVIDER_ID, getPreset, getSearchToolPreset, isProviderId, isSearchToolId } from './presets.ts';
export type { ClientDeps, LlmClient, VerifyResult } from './types.ts';
export { createSearchTool, searchToolProblem, describeSearchError } from './searchTools.ts';
export type { SearchTool } from './searchTools.ts';

/** Crea el cliente adecuado según el tipo de proveedor. */
export function createClient(cfg: ProviderConfig, deps: ClientDeps = {}): LlmClient {
  switch (cfg.kind) {
    case 'anthropic':
      return new AnthropicClient(cfg, deps);
    case 'gemini':
      return new GeminiClient(cfg, deps);
    case 'openai':
    case 'xai':
      return new ResponsesClient(cfg, deps);
    case 'openrouter':
      return new OpenRouterClient(cfg, deps);
    case 'perplexity':
      return new PerplexityClient(cfg, deps);
    case 'openai-compatible':
    default:
      return new OpenAiCompatibleClient(cfg, deps);
  }
}

export const PROVIDER_KINDS: ProviderKind[] = [
  'openai-compatible',
  'openai',
  'openrouter',
  'anthropic',
  'gemini',
  'xai',
  'perplexity',
];

/** Configuración por defecto de un proveedor (sin clave). */
export function defaultProviderConfig(id: ProviderId): ProviderConfig {
  const p = getPreset(id);
  return { id, kind: p.kind, baseUrl: p.defaultBaseUrl, model: p.defaultModel, apiKey: '' };
}

/** Enmascara una clave para mostrarla en la interfaz: nunca revela más de 4 caracteres finales. */
export function maskApiKey(key: string): string {
  const k = (key ?? '').trim();
  if (!k) return '';
  if (k.length <= 8) return '••••';
  return `••••${k.slice(-4)}`;
}
