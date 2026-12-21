//! Catálogo de proveedores de IA y herramientas de búsqueda web soportadas.

import type { ProviderId, ProviderPreset, SearchToolId, SearchToolPreset } from '../types.ts';

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'freellmapi',
    kind: 'openai-compatible',
    label: 'FreeLLMAPI (local)',
    defaultBaseUrl: 'http://localhost:3001/v1',
    defaultModel: 'auto',
    needsKey: false,
    nativeWebSearch: false,
    hint: 'Gateway local compatible con OpenAI: http://localhost:3001/v1 si lo corres como servidor, o http://localhost:31415/v1 con la app de escritorio. Modelo «auto» por defecto.',
  },
  {
    id: 'openai',
    kind: 'openai',
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: '',
    needsKey: true,
    nativeWebSearch: true,
    hint: 'API Responses con la herramienta web_search para el agente de búsqueda. Deja el modelo vacío para listar los disponibles al probar la conexión.',
  },
  {
    id: 'openrouter',
    kind: 'openrouter',
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: '',
    needsKey: true,
    nativeWebSearch: true,
    hint: 'Un solo endpoint para cientos de modelos. La búsqueda web usa el plugin :online del modelo.',
  },
  {
    id: 'anthropic',
    kind: 'anthropic',
    label: 'Anthropic (Claude)',
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: '',
    needsKey: true,
    nativeWebSearch: true,
    hint: 'API Messages; búsqueda web nativa con la herramienta web_search del servidor.',
  },
  {
    id: 'gemini',
    kind: 'gemini',
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: '',
    needsKey: true,
    nativeWebSearch: true,
    hint: 'generateContent con grounding de Google Search.',
  },
  {
    id: 'xai',
    kind: 'xai',
    label: 'xAI (Grok)',
    defaultBaseUrl: 'https://api.x.ai/v1',
    defaultModel: '',
    needsKey: true,
    nativeWebSearch: true,
    hint: 'API Responses de xAI con la herramienta web_search.',
  },
  {
    id: 'perplexity',
    kind: 'perplexity',
    label: 'Perplexity',
    defaultBaseUrl: 'https://api.perplexity.ai',
    defaultModel: 'sonar',
    needsKey: true,
    nativeWebSearch: true,
    hint: 'Respuestas con búsqueda web (Agent API / Sonar) y Search API para resultados crudos.',
  },
  {
    id: 'ollama',
    kind: 'openai-compatible',
    label: 'Ollama (local)',
    defaultBaseUrl: 'http://localhost:11434/v1',
    defaultModel: '',
    needsKey: false,
    nativeWebSearch: false,
    hint: 'Modelos locales de Ollama; no requiere clave.',
  },
  {
    id: 'compatible',
    kind: 'openai-compatible',
    label: 'Otro compatible con OpenAI',
    defaultBaseUrl: 'http://localhost:8000/v1',
    defaultModel: '',
    needsKey: false,
    nativeWebSearch: false,
    hint: 'Cualquier servidor /chat/completions: Groq, DeepSeek, Mistral, LM Studio, vLLM…',
  },
];

export const DEFAULT_PROVIDER_ID: ProviderId = 'freellmapi';

export function getPreset(id: ProviderId): ProviderPreset {
  return PROVIDER_PRESETS.find((p) => p.id === id) ?? PROVIDER_PRESETS[0];
}

export function isProviderId(v: unknown): v is ProviderId {
  return typeof v === 'string' && PROVIDER_PRESETS.some((p) => p.id === v);
}

export const SEARCH_TOOL_PRESETS: SearchToolPreset[] = [
  {
    id: 'none',
    label: 'Sin herramienta de búsqueda',
    defaultBaseUrl: '',
    needsKey: false,
    hint: 'Solo los proveedores con búsqueda nativa podrán ejecutar el agente de búsqueda web.',
  },
  {
    id: 'tavily',
    label: 'Tavily',
    defaultBaseUrl: 'https://api.tavily.com',
    needsKey: true,
    hint: 'Búsqueda + extracción pensada para agentes (plan gratuito con créditos mensuales).',
  },
  {
    id: 'exa',
    label: 'Exa',
    defaultBaseUrl: 'https://api.exa.ai',
    needsKey: true,
    hint: 'Búsqueda semántica con texto de la página en la misma respuesta.',
  },
  {
    id: 'brave',
    label: 'Brave Search',
    defaultBaseUrl: 'https://api.search.brave.com',
    needsKey: true,
    hint: 'Índice propio e independiente; endpoint web/search.',
  },
];

export function getSearchToolPreset(id: SearchToolId): SearchToolPreset {
  return SEARCH_TOOL_PRESETS.find((p) => p.id === id) ?? SEARCH_TOOL_PRESETS[0];
}

export function isSearchToolId(v: unknown): v is SearchToolId {
  return typeof v === 'string' && SEARCH_TOOL_PRESETS.some((p) => p.id === v);
}
