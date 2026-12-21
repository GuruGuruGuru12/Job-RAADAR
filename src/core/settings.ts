//! Ajustes de IA persistidos en la tabla `settings` de la base (compartidos por CLI y GUI).

import type { ProviderId, SearchToolConfig, SearchToolId } from './types.ts';
import { getPreset, getSearchToolPreset, isProviderId, isSearchToolId } from './providers/presets.ts';
import type { Database } from './db.ts';

export const AI_SETTINGS_KEY = 'ai_settings';
/** Filtros de la pestaña Búsqueda guardados por la app de escritorio. */
export const FILTERS_KEY = 'search_filters';
/** Clave heredada de la versión Rust: API key de FreeLLMAPI. */
export const LEGACY_API_KEY = 'llm_api_key';
/** Prefijo de las claves guardadas cifradas por el proceso main con safeStorage de Electron. */
export const ENC_PREFIX = 'enc:';
export const PLAIN_PREFIX = 'plain:';

export interface ProviderSettings {
  baseUrl: string;
  model: string;
}

export interface StoredAiSettings {
  activeProvider: ProviderId;
  providers: Partial<Record<ProviderId, ProviderSettings>>;
  searchTool: { id: SearchToolId; baseUrl: string };
}

export function defaultAiSettings(): StoredAiSettings {
  return { activeProvider: 'freellmapi', providers: {}, searchTool: { id: 'none', baseUrl: '' } };
}

export function normalizeAiSettings(input: unknown): StoredAiSettings {
  const d = defaultAiSettings();
  if (!input || typeof input !== 'object') return d;
  const o = input as Record<string, unknown>;
  const active = isProviderId(o.activeProvider) ? o.activeProvider : d.activeProvider;
  const providers: Partial<Record<ProviderId, ProviderSettings>> = {};
  if (o.providers && typeof o.providers === 'object') {
    for (const [id, v] of Object.entries(o.providers as Record<string, unknown>)) {
      if (!isProviderId(id) || !v || typeof v !== 'object') continue;
      const p = v as Record<string, unknown>;
      providers[id] = {
        baseUrl: typeof p.baseUrl === 'string' ? p.baseUrl.trim() : '',
        model: typeof p.model === 'string' ? p.model.trim() : '',
      };
    }
  }
  const st = (o.searchTool ?? {}) as Record<string, unknown>;
  const stId = isSearchToolId(st.id) ? st.id : 'none';
  return {
    activeProvider: active,
    providers,
    searchTool: { id: stId, baseUrl: typeof st.baseUrl === 'string' ? st.baseUrl.trim() : '' },
  };
}

export function loadAiSettings(db: Database): StoredAiSettings {
  const raw = db.getSetting(AI_SETTINGS_KEY);
  if (!raw) return defaultAiSettings();
  try {
    return normalizeAiSettings(JSON.parse(raw));
  } catch {
    return defaultAiSettings();
  }
}

export function saveAiSettings(db: Database, settings: StoredAiSettings): void {
  db.setSetting(AI_SETTINGS_KEY, JSON.stringify(normalizeAiSettings(settings)));
}

/** Nombre de la clave en `settings` para la API key de un proveedor. */
export function keySettingName(id: ProviderId): string {
  return `llm_api_key_${id}`;
}

/** Nombre de la clave en `settings` para la API key de una herramienta de búsqueda (Tavily, Exa, Brave). */
export function searchKeySettingName(id: string): string {
  return `llm_search_key_${id}`;
}

/** URL base y modelo efectivos de un proveedor según los ajustes guardados. */
export function providerSettingsOrDefaults(s: StoredAiSettings, id: ProviderId): ProviderSettings {
  const preset = getPreset(id);
  const saved = s.providers[id];
  return {
    baseUrl: saved?.baseUrl?.trim() || preset.defaultBaseUrl,
    model: saved?.model?.trim() || preset.defaultModel,
  };
}

export function searchToolConfig(s: StoredAiSettings, apiKey: string): SearchToolConfig {
  return { id: s.searchTool.id, baseUrl: s.searchTool.baseUrl, apiKey };
}

export { getSearchToolPreset };
