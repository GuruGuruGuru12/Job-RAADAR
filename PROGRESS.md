# cl-job-radar 2.0 (Electron) — estado de la reconstrucción

> Reconstrucción en Electron + TypeScript a partir de los 3 archivos Rust disponibles
> (`crates/app/src/cli.rs`, `gui/mod.rs`, `gui/search_tab.rs`). El repo GitHub `Job-RAADAR`
> respondió 404, así que el núcleo Rust original (core, scrapers, orchestrator, CV) no estaba disponible.

## Hecho

| Archivo | Contenido |
|---|---|
| `package.json`, `tsconfig.json`, `esbuild.mjs`, `electron-builder.yml`, `.gitignore` | Andamiaje: build con esbuild (main, preload, renderer, CLI), empaquetado con electron-builder, tests con `node --test` (Node 24 ejecuta `.ts` directamente). |
| `src/core/types.ts` | Modelo de datos: `Job`, `SearchFilters`, `VerifiedModality`, `ScanSummary`, `ScanEvent`, `JobEvaluation`, CV (`CvProfileData`, `CvProposalData`, `TailoredCv`), proveedores IA (`ProviderPreset`, `ProviderConfig`, `ProviderView`, `AgentLead`…). |
| `src/core/util.ts` | `stripHtml`, `fold`, `canonicalUrl`, `extractJson`, `mapPool`, timeouts/AbortSignal, `sentenceContaining`, `truncate`, `toIsoDate`. |
| `src/core/filters.ts` | `splitTerms`, `parseMinSalary`, `detectMonthlyClp`, `jobHash`, `jobFingerprint`, `normalizeRawJob`, `checkJobFilters`, `jobMatchesModality`. |
| `src/core/db.ts` | `Database` sobre `node:sqlite` (sin módulos nativos): settings, jobs (upsert con dedupe por URL canónica o huella título+empresa+ubicación), evaluaciones, `cv_profiles`, `tailored_cvs`. Aparta una tabla `jobs` de la versión Rust si la detecta. |
| `src/core/ai/prompts.ts` | Prompts + parsers: evaluación (score, modalidad, evidencia literal con `groundEvidence`), agente de búsqueda (`leadFinderPrompt`, `parseLeads`, `queriesPrompt`, `extractLeadsPrompt`), adaptación de CV. |
| `src/core/providers/http.ts` | `httpJson` con timeout, cancelación y errores legibles (`HttpError`). |
| `src/core/providers/presets.ts` | 9 proveedores: FreeLLMAPI (por defecto, `http://localhost:3001/v1`, modelo `auto`), OpenAI, OpenRouter, Anthropic, Gemini, xAI, Perplexity, Ollama, compatible OpenAI. 3 herramientas de búsqueda: Tavily, Exa, Brave. |
| `src/core/providers/types.ts` | Interfaz `LlmClient` (`chat`, `verify`, `listModels`, `webSearch?`, `searchLeads?`). |
| `src/core/providers/openai.ts` | `OpenAiCompatibleClient` (/chat/completions, /models), `OpenRouterClient` (plugin `:online`), `ResponsesClient` (API Responses: OpenAI y xAI con `web_search`). |

## Falta (en orden)

1. `src/core/providers/anthropic.ts`, `gemini.ts`, `xai.ts`, `perplexity.ts`, `searchTools.ts`, `index.ts` (factoría).
2. `src/core/scrapers/`: GetOnBoard (`GET /api/v0/search/jobs?query=…&per_page=…`, requiere User-Agent de navegador), RemoteOK (`https://remoteok.com/api`, saltar el primer elemento legal), Arbeitnow (`/api/job-board-api`), Remotive (`/api/remote-jobs?search=`, límite ~4 llamadas/día), Jobicy (`/api/v2/remote-jobs`) y mock. Respuestas verificadas el 2026-12-21.
3. `src/core/ai/evaluate.ts`, `mock.ts`, `agentSearch.ts` (agente nativo o pipeline LLM + herramienta de búsqueda).
4. `src/core/cv/` (importar .docx con mammoth, exportar con docx) y `src/core/orchestrator.ts` (barrido, eventos, cancelación).
5. `src/core/cli.ts` + `src/cli/index.ts` (`--scan-once`, `--eval-only`, `--list-portals`, `--db`, `--api-key`, `--base-url`, `--model`, `--provider`, `--portals`, `--keywords`, `--max`, `--mock-ai`, `--mock-scrape`).
6. `src/main/main.ts`, `src/main/ipc.ts`, `src/main/secrets.ts` (safeStorage), `src/preload/preload.ts`.
7. `src/renderer/` (3 pestañas: Búsqueda, Ofertas, CV; Configuración IA con proveedor, URL base, modelo, API key enmascarada y «Probar conexión»).
8. `test/*.test.ts` y `README.md`.

## Decisiones tomadas

- **Sin módulos nativos**: SQLite vía `node:sqlite` (Node ≥ 22.13 / Electron 45).
- **Claves fuera del renderer**: el proceso main cifra con `safeStorage` y expone solo `hasKey` + máscara.
- **Búsqueda en dos capas**: portales/APIs estructuradas (gratis, fiables) + agente de búsqueda web (leads con cita) que entran al mismo normalizador y evaluador.
- **Correcciones respecto al Rust**: el campo de API key se sincroniza antes de cada barrido y puede borrarse; la prioridad será CLI > BD > vacío; se elimina la tautología de `snapshot_filters`.
- `crates/` se conserva como referencia y no se toca.
