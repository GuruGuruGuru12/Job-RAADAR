//! Configuración compartida de IA: runtime del barrido y validación de proveedores.

import type { ProviderConfig, SearchToolConfig } from '../types.ts';
import { createClient, defaultProviderConfig, getPreset, isProviderId, isSearchToolId, type ClientDeps, type LlmClient } from '../providers/index.ts';

export interface LlmRuntime {
  /** true = no se llama a ningún proveedor; evaluación y CV simulados en local. */
  mock: boolean;
  provider: ProviderConfig;
  searchTool: SearchToolConfig;
}

export function defaultRuntime(): LlmRuntime {
  return {
    mock: false,
    provider: defaultProviderConfig('freellmapi'),
    searchTool: { id: 'none', baseUrl: '', apiKey: '' },
  };
}

/**
 * Problema de configuración del proveedor, o null si está listo para usarse.
 * `requireModel` se desactiva para «Probar conexión», que solo lista modelos.
 */
export function providerProblem(cfg: ProviderConfig, opts: { requireModel?: boolean } = {}): string | null {
  const preset = getPreset(cfg.id);
  const base = (cfg.baseUrl.trim() || preset.defaultBaseUrl).trim();
  let url: URL | null = null;
  try {
    url = new URL(base);
  } catch {
    url = null;
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    return `La URL base de ${preset.label} no es válida: «${cfg.baseUrl || preset.defaultBaseUrl}».`;
  }
  if (preset.needsKey && !cfg.apiKey.trim()) {
    return `${preset.label} necesita una API key.`;
  }
  if (opts.requireModel !== false && !cfg.model.trim() && !preset.defaultModel) {
    return `Indica un modelo de ${preset.label} (puedes listarlos con «Probar conexión»).`;
  }
  return null;
}

export function safeCreateClient(cfg: ProviderConfig, deps: ClientDeps = {}): LlmClient | null {
  return isProviderId(cfg.id) ? createClient(cfg, deps) : null;
}

/** Etiqueta corta para logs: «mock local», «FreeLLMAPI · auto», «OpenAI · gpt-5». */
export function runtimeLabel(rt: Pick<LlmRuntime, 'mock' | 'provider'>): string {
  if (rt.mock) return 'mock local (--mock-ai)';
  const preset = getPreset(rt.provider.id);
  const model = rt.provider.model.trim() || preset.defaultModel || 'sin modelo';
  return `${preset.label} · ${model}`;
}

export function normalizeRuntime(input: Partial<LlmRuntime> | null | undefined): LlmRuntime {
  const d = defaultRuntime();
  const p = input?.provider;
  const id = p && isProviderId(p.id) ? p.id : d.provider.id;
  const preset = getPreset(id);
  const st = input?.searchTool;
  const stId = st && isSearchToolId(st.id) ? st.id : 'none';
  return {
    mock: Boolean(input?.mock),
    provider: {
      id,
      kind: preset.kind,
      baseUrl: (p?.baseUrl ?? '').trim() || preset.defaultBaseUrl,
      model: (p?.model ?? '').trim() || preset.defaultModel,
      apiKey: typeof p?.apiKey === 'string' ? p.apiKey : '',
    },
    searchTool: {
      id: stId,
      baseUrl: (st?.baseUrl ?? '').trim(),
      apiKey: typeof st?.apiKey === 'string' ? st.apiKey : '',
    },
  };
}
