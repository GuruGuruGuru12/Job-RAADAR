//! Herramientas de búsqueda web para agentes: Tavily, Exa y Brave Search.

import type { SearchToolConfig, SearchToolId, WebResult, WebSearchRequest } from '../types.ts';
import { stripHtml, toIsoDate, truncate } from '../util.ts';
import { HttpError, httpJson, joinUrl, type FetchLike } from './http.ts';
import { getSearchToolPreset } from './presets.ts';

export interface SearchTool {
  id: SearchToolId;
  label: string;
  search(req: WebSearchRequest): Promise<WebResult[]>;
}

export function createSearchTool(cfg: SearchToolConfig, fetchImpl?: FetchLike): SearchTool | null {
  const preset = getSearchToolPreset(cfg.id);
  const base = (cfg.baseUrl.trim() || preset.defaultBaseUrl).replace(/\/+$/, '');
  const key = cfg.apiKey.trim();
  const host = (u: string) => {
    try {
      return new URL(u).host.toLowerCase();
    } catch {
      return '';
    }
  };

  switch (cfg.id) {
    case 'tavily': {
      // Acepta la URL base (https://api.tavily.com) o el endpoint completo.
      const url = /\/search$/.test(base) ? base : joinUrl(base, '/search');
      return {
        id: 'tavily',
        label: preset.label,
        async search(req) {
          const body: Record<string, unknown> = {
            query: req.query,
            max_results: Math.min(req.maxResults ?? 8, 20),
            search_depth: 'basic',
            include_answer: false,
            include_raw_content: false,
          };
          if (req.allowedDomains?.length) body.include_domains = req.allowedDomains;
          const { data } = await httpJson(url, {
            headers: key ? { Authorization: `Bearer ${key}` } : {},
            body,
            timeoutMs: 45_000,
            signal: req.signal,
            fetchImpl,
          });
          const list = Array.isArray((data as Record<string, unknown>)?.results)
            ? ((data as Record<string, unknown>).results as Record<string, unknown>[])
            : [];
          return list
            .map((r) => ({
              title: truncate(stripHtml(String(r.title ?? r.url ?? '')), 200),
              url: String(r.url ?? ''),
              snippet: truncate(stripHtml(String(r.content ?? r.snippet ?? '')), 600),
              published_at: toIsoDate(r.published_date),
              source: 'tavily',
            }))
            .filter((r) => r.url && r.title);
        },
      };
    }
    case 'exa': {
      const url = /\/search$/.test(base) ? base : joinUrl(base, '/search');
      return {
        id: 'exa',
        label: preset.label,
        async search(req) {
          const body: Record<string, unknown> = {
            query: req.query,
            numResults: Math.min(req.maxResults ?? 8, 20),
            type: 'auto',
            contents: { text: { maxCharacters: 700 } },
          };
          if (req.allowedDomains?.length) body.includeDomains = req.allowedDomains;
          const { data } = await httpJson(url, {
            headers: { 'x-api-key': key },
            body,
            timeoutMs: 45_000,
            signal: req.signal,
            fetchImpl,
          });
          const list = Array.isArray((data as Record<string, unknown>)?.results)
            ? ((data as Record<string, unknown>).results as Record<string, unknown>[])
            : [];
          return list
            .map((r) => {
              const highlights = Array.isArray(r.highlights) ? (r.highlights as unknown[]).join(' ') : '';
              return {
                title: truncate(stripHtml(String(r.title ?? r.url ?? '')), 200),
                url: String(r.url ?? ''),
                snippet: truncate(stripHtml(String(r.text ?? highlights ?? '')), 600),
                published_at: toIsoDate(r.publishedDate),
                source: 'exa',
              };
            })
            .filter((r) => r.url && r.title);
        },
      };
    }
    case 'brave': {
      // Base esperada: https://api.search.brave.com → /res/v1/web/search
      const url =
        /\/res\/v1\/web\/search$/.test(base)
          ? base
          : /\/res\/v1$/.test(base)
            ? `${base}/web/search`
            : joinUrl(base, '/res/v1/web/search');
      return {
        id: 'brave',
        label: preset.label,
        async search(req) {
          const params = new URLSearchParams({
            q: req.query,
            count: String(Math.min(req.maxResults ?? 8, 20)),
            extra_snippets: 'true',
          });
          const { data } = await httpJson(`${url}?${params.toString()}`, {
            headers: { 'X-Subscription-Token': key, Accept: 'application/json' },
            timeoutMs: 45_000,
            signal: req.signal,
            fetchImpl,
          });
          const web = (data as Record<string, unknown>)?.web as Record<string, unknown> | undefined;
          const list = Array.isArray(web?.results) ? (web.results as Record<string, unknown>[]) : [];
          return list
            .map((r) => ({
              title: truncate(stripHtml(String(r.title ?? r.url ?? '')), 200),
              url: String(r.url ?? ''),
              snippet: truncate(stripHtml(String(r.description ?? '') + ' ' + (Array.isArray(r.extra_snippets) ? (r.extra_snippets as string[]).join(' ') : '')), 600),
              published_at: toIsoDate(r.page_age ?? r.age),
              source: 'brave',
            }))
            .filter((r) => r.url && r.title);
        },
      };
    }
    case 'none':
    default:
      return null;
  }
}

/** Validación ligera de la configuración de la herramienta (sin red). */
export function searchToolProblem(cfg: SearchToolConfig): string | null {
  const preset = getSearchToolPreset(cfg.id);
  if (!preset.needsKey) return null;
  if (!cfg.apiKey.trim()) return `${preset.label} necesita una API key.`;
  if (!(cfg.baseUrl.trim() || preset.defaultBaseUrl)) return `${preset.label} necesita una URL base.`;
  return null;
}

export function describeSearchError(e: unknown): string {
  if (e instanceof HttpError) return e.message;
  return e instanceof Error ? e.message : String(e);
}
