//! Orquestador del barrido: portales → normalización/filtros → dedupe en BD → agente web → evaluación IA.

import { Database } from './db.ts';
import { checkJobFilters, normalizeRawJob } from './filters.ts';
import { runAgentSearch } from './ai/agentSearch.ts';
import { evaluateJob } from './ai/evaluate.ts';
import { mockEvaluate } from './ai/mock.ts';
import { providerProblem, runtimeLabel, type LlmRuntime } from './ai/llm.ts';
import { createClient, createSearchTool, getPreset, searchToolProblem, type FetchLike } from './providers/index.ts';
import { portalIds, portalInfo, scrapeMock } from './scrapers/index.ts';
import type { AgentSearchRequest, RawJob, ScanEvent, SearchFilters } from './types.ts';
import { MODALITY_BADGE, ScanSummary, normalizeFilters } from './types.ts';
import { errorMessage, isAbortError, nowIso, sha1, toIsoDate } from './util.ts';

export interface ScanConfig {
  dbPath: string;
  filters: SearchFilters;
  llm: LlmRuntime;
  mockScrape: boolean;
  evalOnly: boolean;
  /** Cliente HTTP inyectable (pruebas); si falta se usa `fetch` global. */
  fetchImpl?: FetchLike;
}

const MAX_FILTER_LOGS = 15;

function modalityText(m: keyof typeof MODALITY_BADGE): string {
  return MODALITY_BADGE[m] ?? m;
}

export async function runScan(
  cfg: ScanConfig,
  emit: (ev: ScanEvent) => void,
  signal?: AbortSignal,
): Promise<ScanSummary> {
  const log = (line: string) => emit({ type: 'log', line });
  const summary = new ScanSummary();
  summary.eval_only = cfg.evalOnly;
  summary.started_at = nowIso();
  const filters = normalizeFilters(cfg.filters);
  const db = new Database(cfg.dbPath);

  try {
    for (const notice of db.notices) log(`[bd] ${notice}`);

    // ---------- Validación de portales ----------
    const selected = filters.portals.length > 0 ? filters.portals : portalIds();
    for (const id of selected) {
      if (!portalInfo(id)) throw new Error(`portal desconocido: ${id}. Usa --list-portals para ver los ids válidos.`);
    }
    if (!cfg.evalOnly && filters.keywords.length === 0) {
      throw new Error('Debes indicar al menos una palabra clave (--keywords).');
    }

    let filteredLogged = 0;
    let filterOverflowLogged = false;
    const ingest = (raws: RawJob[], countAsAgent: boolean): number => {
      let insertedHere = 0;
      for (const raw of raws) {
        summary.scraped++;
        const job = normalizeRawJob(raw);
        const verdict = checkJobFilters(job, filters);
        if (!verdict.ok) {
          summary.filtered++;
          if (filteredLogged < MAX_FILTER_LOGS) {
            filteredLogged++;
            log(`[descarte] ${job.portal}: ${job.title} — ${verdict.reason}`);
          } else if (!filterOverflowLogged) {
            filterOverflowLogged = true;
            log(`[descarte] … se omiten los descartes restantes en el log (van ${summary.filtered} en total).`);
          }
          continue;
        }
        try {
          const res = db.insertJob(job);
          if (res.status === 'inserted') {
            summary.inserted++;
            insertedHere++;
            if (countAsAgent) summary.agent_leads++;
          } else {
            summary.merged++;
          }
        } catch (e) {
          summary.errors.push(`no se pudo guardar «${job.title}»: ${errorMessage(e)}`);
        }
      }
      return insertedHere;
    };

    // ---------- Fase 1: portales (y agente) ----------
    if (!cfg.evalOnly) {
      type Task = { name: string; stage: string; run: () => Promise<{ jobs: RawJob[]; errors: string[] }> };
      const tasks: Task[] = [];
      if (cfg.mockScrape) {
        tasks.push({
          name: 'mock-scrape',
          stage: 'Cargando avisos de ejemplo locales…',
          run: () =>
            scrapeMock({
              keywords: filters.keywords,
              maxPerKeyword: filters.max_per_portal,
              signal,
              log,
            }),
        });
      } else {
        for (const id of selected) {
          const portal = portalInfo(id)!;
          tasks.push({
            name: portal.id,
            stage: `Consultando ${portal.display_name}…`,
            run: () =>
              portal.scrape({
                keywords: filters.keywords,
                maxPerKeyword: filters.max_per_portal,
                signal,
                log,
                fetchImpl: cfg.fetchImpl,
              }),
          });
        }
      }
      const runAgent = filters.use_agent;
      const total = tasks.length + (runAgent ? 1 : 0);
      let done = 0;
      emit({ type: 'progress', done, total });

      const taskPromises = tasks.map(async (t) => {
        emit({ type: 'stage', stage: t.stage });
        try {
          return await t.run();
        } catch (e) {
          if (isAbortError(e)) return { jobs: [] as RawJob[], errors: [] as string[] };
          return { jobs: [] as RawJob[], errors: [`${t.name}: ${errorMessage(e)}`] };
        } finally {
          done++;
          emit({ type: 'progress', done: Math.min(done, total), total });
        }
      });

      const agentPromise: Promise<{ jobs: RawJob[]; errors: string[] }> = runAgent
        ? (async () => {
            emit({ type: 'stage', stage: 'Agente de búsqueda web…' });
            try {
              return await runAgentPhase(cfg.llm, filters, log, signal, cfg.fetchImpl);
            } catch (e) {
              return { jobs: [], errors: [`agente: ${errorMessage(e)}`] };
            } finally {
              done++;
              emit({ type: 'progress', done: Math.min(done, total), total });
            }
          })()
        : Promise.resolve({ jobs: [], errors: [] });

      const [portalResults, agentResult] = await Promise.all([Promise.all(taskPromises), agentPromise]);

      const portalJobs: RawJob[] = [];
      for (const res of portalResults) {
        portalJobs.push(...res.jobs);
        for (const err of res.errors) {
          summary.errors.push(err);
          log(`[aviso] ${err}`);
        }
      }
      ingest(portalJobs, false);

      if (runAgent) {
        for (const err of agentResult.errors) {
          summary.errors.push(err);
          log(`[agente] aviso: ${err}`);
        }
        if (agentResult.jobs.length > 0) {
          const newOnes = ingest(agentResult.jobs, true);
          log(`[agente] ${agentResult.jobs.length} ofertas encontradas → ${newOnes} nuevas`);
        }
      }

      log(
        `[barrido] ${summary.scraped} avisos obtenidos · ${summary.inserted} nuevos · ${summary.merged} ya conocidos · ${summary.filtered} descartados por filtros`,
      );
      emit({ type: 'jobs-changed' });
    }

    // ---------- Fase 2: evaluación IA ----------
    const providerTag = cfg.llm.mock ? 'mock' : cfg.llm.provider.id;
    const modelTag = cfg.llm.mock
      ? 'mock'
      : cfg.llm.provider.model.trim() || getPreset(cfg.llm.provider.id).defaultModel || 'auto';
    const pending = cfg.evalOnly ? db.jobsPendingFor(providerTag, modelTag) : db.pendingJobs();

    if (pending.length === 0) {
      log('[ia] no hay ofertas pendientes de evaluación');
    } else {
      emit({ type: 'stage', stage: `Evaluando ${pending.length} ofertas con ${runtimeLabel(cfg.llm)}…` });
      emit({ type: 'progress', done: 0, total: pending.length });

      if (cfg.llm.mock) {
        for (let i = 0; i < pending.length; i++) {
          if (signal?.aborted) break;
          const job = pending[i];
          const ev = mockEvaluate(job, filters);
          db.updateJobEvaluation(job.id, ev, 'mock', 'mock');
          summary.evaluated++;
          log(`[ia] ${ev.score} · ${modalityText(ev.modality)} · ${job.title} @ ${job.company}`);
          emit({ type: 'progress', done: i + 1, total: pending.length });
        }
      } else {
        const problem = providerProblem(cfg.llm.provider);
        if (problem) {
          summary.errors.push(`IA: ${problem}`);
          summary.eval_failed = pending.length;
          log(`[ia] ${problem}`);
        } else {
          const client = createClient(cfg.llm.provider, { fetchImpl: cfg.fetchImpl });
          for (let i = 0; i < pending.length; i++) {
            if (signal?.aborted) break;
            const job = pending[i];
            try {
              const { evaluation, model } = await evaluateJob(client, job, filters, signal);
              db.updateJobEvaluation(job.id, evaluation, providerTag, model);
              summary.evaluated++;
              const note = evaluation.modality_evidence ? '' : ' (sin evidencia literal)';
              log(`[ia] ${evaluation.score} · ${modalityText(evaluation.modality)} · ${job.title} @ ${job.company}${note}`);
            } catch (e) {
              if (isAbortError(e)) break;
              const msg = errorMessage(e);
              summary.eval_failed++;
              summary.errors.push(`evaluación «${job.title}»: ${msg}`);
              db.markEvalFailed(job.id);
              log(`[ia] error en «${job.title}»: ${msg}`);
              if (/HTTP (401|403|404)/.test(msg)) {
                log('[ia] se detiene la evaluación: el proveedor rechazó la configuración (clave, URL base o modelo).');
                emit({ type: 'progress', done: i + 1, total: pending.length });
                break;
              }
            }
            emit({ type: 'progress', done: i + 1, total: pending.length });
          }
        }
      }
      emit({ type: 'jobs-changed' });
    }

    summary.finished_at = nowIso();
    emit({ type: 'finished', summary });
    return summary;
  } finally {
    db.close();
  }
}

/**
 * Ejecuta el agente de búsqueda web y convierte los leads en ofertas crudas.
 * Los leads entran al mismo pipeline (normalización, filtros, dedupe, evaluación) que los portales.
 */
async function runAgentPhase(
  llm: LlmRuntime,
  filters: SearchFilters,
  log: (line: string) => void,
  signal?: AbortSignal,
  fetchImpl?: FetchLike,
): Promise<{ jobs: RawJob[]; errors: string[] }> {
  if (llm.mock) {
    log('[agente] omitido: modo mock-ai activo');
    return { jobs: [], errors: [] };
  }
  const problem = providerProblem(llm.provider);
  if (problem) return { jobs: [], errors: [`agente omitido: ${problem}`] };

  const client = createClient(llm.provider, { fetchImpl });
  let searchTool = null;
  if (llm.searchTool.id !== 'none') {
    const toolProblem = searchToolProblem(llm.searchTool);
    if (toolProblem) log(`[agente] herramienta de búsqueda sin configurar: ${toolProblem}`);
    else searchTool = createSearchTool(llm.searchTool, fetchImpl);
  }

  const req: AgentSearchRequest = {
    keywords: filters.keywords,
    include_terms: filters.include_terms,
    exclude_terms: filters.exclude_terms,
    location: filters.location,
    modality: filters.modality,
    maxLeads: filters.agent_max,
    signal,
  };
  const out = await runAgentSearch(req, { client, searchTool, log });
  log(`[agente] ${client.label}${out.via === 'native' ? ' · búsqueda nativa' : out.via === 'pipeline' ? ' · pipeline de búsqueda' : ''}`);
  const jobs: RawJob[] = out.leads.map((l) => ({
    portal: 'agente',
    external_id: sha1('lead:' + l.url).slice(0, 16),
    url: l.url,
    title: l.title,
    company: l.company,
    location: l.location ?? null,
    modality_raw: l.modality_hint ?? null,
    salary_text: l.salary_text ?? null,
    description: l.snippet ?? '',
    tags: [],
    published_at: toIsoDate(l.published_at),
  }));
  return { jobs, errors: out.errors };
}
