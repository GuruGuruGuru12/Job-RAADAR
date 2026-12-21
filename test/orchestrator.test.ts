//! Orquestador del barrido: portales/mock → filtros → dedupe → agente → evaluación, con eventos.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LlmRuntime } from '../src/core/ai/llm.ts';
import { Database } from '../src/core/db.ts';
import { runScan, type ScanConfig } from '../src/core/orchestrator.ts';
import type { RawJob, ScanEvent, ScanSummary, SearchFilters } from '../src/core/types.ts';
import { ScanSummary as Summary, defaultFilters } from '../src/core/types.ts';
import { tempDir } from './helpers.ts';

function mockRuntime(): LlmRuntime {
  return {
    mock: true,
    provider: { id: 'freellmapi', kind: 'openai-compatible', baseUrl: 'http://localhost:3001/v1', model: 'auto', apiKey: '' },
    searchTool: { id: 'none', baseUrl: '', apiKey: '' },
  };
}

function config(dbPath: string, over: Partial<ScanConfig> = {}): ScanConfig {
  return {
    dbPath,
    filters: { ...defaultFilters(), keywords: ['programador'] },
    llm: mockRuntime(),
    mockScrape: true,
    evalOnly: false,
    ...over,
  };
}

function filters(over: Partial<SearchFilters>): SearchFilters {
  return { ...defaultFilters(), ...over };
}

interface RunResult {
  summary: ScanSummary;
  events: ScanEvent[];
  logs: string[];
}

async function scan(cfg: ScanConfig): Promise<RunResult> {
  const events: ScanEvent[] = [];
  const summary = await runScan(cfg, (ev) => events.push(ev));
  const logs = events.filter((e): e is Extract<ScanEvent, { type: 'log' }> => e.type === 'log').map((e) => e.line);
  return { summary, events, logs };
}

function readJobs(dbPath: string) {
  const db = new Database(dbPath);
  try {
    return { jobs: db.allJobs(), counts: db.modalityCounts() };
  } finally {
    db.close();
  }
}

describe('runScan · modo simulado (mock scrape + mock AI)', () => {
  it('ingesta los avisos que pasan filtros, los evalúa y emite eventos de progreso y cierre', async () => {
    const tmp = tempDir();
    try {
      const dbPath = tmp.file('scan.db');
      const { summary, events, logs } = await scan(config(dbPath));

      assert.equal(summary.scraped, 3);
      assert.equal(summary.inserted, 3);
      assert.equal(summary.merged, 0);
      assert.equal(summary.filtered, 0);
      assert.equal(summary.agent_leads, 0);
      assert.equal(summary.evaluated, 3);
      assert.equal(summary.eval_failed, 0);
      assert.deepEqual(summary.errors, []);
      assert.equal(summary.eval_only, false);
      assert.ok(summary.started_at && summary.finished_at);
      assert.equal(summary.headline(), 'Barrido: 3 nuevas · 3 evaluadas');

      // Eventos: progreso inicial, etapas, descarga de trabajos, cambio de ofertas y cierre.
      assert.deepEqual(events[0], { type: 'progress', done: 0, total: 1 });
      const last = events[events.length - 1];
      assert.equal(last.type, 'finished');
      assert.equal(last.type === 'finished' && last.summary.headline(), 'Barrido: 3 nuevas · 3 evaluadas');
      const stages = events.filter((e) => e.type === 'stage');
      assert.ok(stages.some((s) => s.type === 'stage' && /Cargando avisos de ejemplo/.test(s.stage)));
      assert.ok(stages.some((s) => s.type === 'stage' && /Evaluando 3 ofertas con mock local/.test(s.stage)));
      const progress = events.filter((e) => e.type === 'progress');
      assert.deepEqual(progress.filter((p) => p.total === 3 && p.done > 0), [{ type: 'progress', done: 1, total: 3 }, { type: 'progress', done: 2, total: 3 }, { type: 'progress', done: 3, total: 3 }]);
      assert.equal(events.filter((e) => e.type === 'jobs-changed').length, 2);

      assert.ok(logs.includes('[mock-scrape] 3 avisos de ejemplo'));
      assert.ok(logs.includes('[barrido] 3 avisos obtenidos · 3 nuevos · 0 ya conocidos · 0 descartados por filtros'));
      assert.ok(logs.includes('[ia] 50 · híbrido · Programador Full-Stack JavaScript @ Retail Norte'));
      assert.ok(logs.includes('[ia] 50 · falso remoto · Analista Programador Python @ Salud Digital SpA'));
      assert.ok(logs.includes('[ia] 50 · híbrido · Programador Java Senior @ Banco Andino'));

      const { jobs, counts } = readJobs(dbPath);
      assert.equal(jobs.length, 3);
      assert.deepEqual(jobs.map((j) => j.external_id).sort(), ['mock-2', 'mock-3', 'mock-6']);
      assert.ok(jobs.every((j) => j.eval_status === 'evaluated' && j.eval_provider === 'mock' && j.eval_model === 'mock' && j.eval_score === 50));
      assert.deepEqual(counts, { real_remote: 0, fake_remote: 1, hybrid: 2, onsite: 0, unclear: 0, none: 0 });
      const falso = jobs.find((j) => j.external_id === 'mock-3');
      assert.equal(falso?.verified_modality, 'fake_remote');
      assert.match(falso?.modality_evidence ?? '', /asistir dos veces por semana a la oficina/);
      assert.ok((falso?.eval_red_flags ?? []).includes('se anuncia remoto pero pide presencialidad'));
      // El sueldo CLP del aviso se normaliza a número.
      assert.equal(jobs.find((j) => j.external_id === 'mock-2')?.salary_min, 1_900_000);
    } finally {
      tmp.cleanup();
    }
  });

  it('un segundo barrido idéntico fusiona todo, no reevalúa y lo refleja en el resumen', async () => {
    const tmp = tempDir();
    try {
      const dbPath = tmp.file('scan.db');
      await scan(config(dbPath));
      const second = await scan(config(dbPath));

      assert.equal(second.summary.scraped, 3);
      assert.equal(second.summary.inserted, 0);
      assert.equal(second.summary.merged, 3);
      assert.equal(second.summary.evaluated, 0);
      assert.equal(second.summary.headline(), 'Barrido: 0 nuevas · 3 ya conocidas · 0 evaluadas');
      assert.ok(second.logs.includes('[ia] no hay ofertas pendientes de evaluación'));
      assert.equal(readJobs(dbPath).jobs.length, 3);
    } finally {
      tmp.cleanup();
    }
  });

  it('evalOnly reevalúa solo las ofertas pendientes del proveedor/modelo activo y no scrapea', async () => {
    const tmp = tempDir();
    try {
      const dbPath = tmp.file('scan.db');
      await scan(config(dbPath));

      // Nueva oferta pendiente insertada "a mano" (como si viniera de otro barrido).
      const db = new Database(dbPath);
      const raw: RawJob = {
        portal: 'getonbrd',
        external_id: 'ext-1',
        url: 'https://www.getonbrd.com/empleos/ext-1',
        title: 'Programador Go',
        company: 'Golang SpA',
        location: 'Santiago',
        description: 'Trabajo presencial en oficina, jornada completa.',
        tags: ['go'],
      };
      const inserted = db.insertJob(raw);
      assert.equal(inserted.status, 'inserted');
      db.close();

      const { summary, logs, events } = await scan(config(dbPath, { evalOnly: true, filters: filters({ keywords: ['programador'] }) }));
      assert.equal(summary.eval_only, true);
      assert.equal(summary.scraped, 0);
      assert.equal(summary.inserted, 0);
      assert.equal(summary.evaluated, 1);
      assert.equal(summary.eval_failed, 0);
      assert.equal(summary.headline(), 'Reevaluación · 1 evaluadas');
      assert.ok(!logs.some((l) => l.includes('[mock-scrape]')), 'evalOnly no debe scrapear');
      assert.ok(logs.some((l) => /^\[ia\] 50 · presencial · Programador Go @ Golang SpA$/.test(l)));
      assert.equal(events.filter((e) => e.type === 'jobs-changed').length, 1);

      const { jobs, counts } = readJobs(dbPath);
      assert.equal(jobs.length, 4);
      assert.equal(jobs.find((j) => j.id === inserted.id)?.verified_modality, 'onsite');
      assert.equal(counts.onsite, 1);
    } finally {
      tmp.cleanup();
    }
  });

  it('evalOnly sin pendientes no llama a la IA', async () => {
    const tmp = tempDir();
    try {
      const dbPath = tmp.file('scan.db');
      const { summary, logs, events } = await scan(config(dbPath, { evalOnly: true }));
      assert.equal(summary.evaluated, 0);
      assert.equal(summary.headline(), 'Reevaluación · 0 evaluadas');
      assert.ok(logs.includes('[ia] no hay ofertas pendientes de evaluación'));
      assert.ok(!events.some((e) => e.type === 'stage' && /Evaluando/.test(e.stage)));
    } finally {
      tmp.cleanup();
    }
  });

  it('aplica los filtros de descarte antes de guardar y lo registra en el log', async () => {
    const tmp = tempDir();
    try {
      const dbPath = tmp.file('scan.db');
      const { summary, logs } = await scan(
        config(dbPath, { filters: filters({ keywords: ['programador'], exclude_terms: ['java'] }) }),
      );
      assert.equal(summary.scraped, 3);
      assert.equal(summary.filtered, 1);
      assert.equal(summary.inserted, 2);
      assert.equal(summary.evaluated, 2);
      assert.equal(summary.headline(), 'Barrido: 2 nuevas · 1 descartadas por filtros · 2 evaluadas');
      assert.ok(logs.includes('[descarte] mock: Programador Java Senior — término excluido «java»'));
      assert.deepEqual(readJobs(dbPath).jobs.map((j) => j.external_id).sort(), ['mock-2', 'mock-3']);

      // Términos de inclusión y blacklist.
      const db2 = tmp.file('scan2.db');
      const r2 = await scan(
        // «python» deja pasar mock-3; «spring» deja pasar mock-6, que luego cae por la blacklist.
        config(db2, { filters: filters({ keywords: ['programador'], include_terms: ['python', 'spring'], blacklist_companies: ['banco'] }) }),
      );
      assert.equal(r2.summary.scraped, 3);
      assert.equal(r2.summary.filtered, 2);
      assert.equal(r2.summary.inserted, 1);
      assert.ok(r2.logs.includes('[descarte] mock: Programador Full-Stack JavaScript — no contiene ninguno de los términos de inclusión'));
      assert.ok(r2.logs.includes('[descarte] mock: Programador Java Senior — empresa en blacklist «banco»'));
      assert.deepEqual(readJobs(db2).jobs.map((j) => j.external_id), ['mock-3']);
    } finally {
      tmp.cleanup();
    }
  });

  it('un portal desconocido lanza un error antes de consultar nada', async () => {
    const tmp = tempDir();
    try {
      const dbPath = tmp.file('scan.db');
      await assert.rejects(() => scan(config(dbPath, { filters: filters({ portals: ['getonboard', 'inexistente'] }) })), /portal desconocido: inexistente/);
      // No se creó ninguna oferta ni se emitió el evento de cierre.
      assert.equal(readJobs(dbPath).jobs.length, 0);
    } finally {
      tmp.cleanup();
    }
  });

  it('con la IA sin configurar registra el error, deja las ofertas pendientes y termina con resumen', async () => {
    const tmp = tempDir();
    try {
      const dbPath = tmp.file('scan.db');
      const llm: LlmRuntime = {
        mock: false,
        provider: { id: 'openai', kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-x', apiKey: '' },
        searchTool: { id: 'none', baseUrl: '', apiKey: '' },
      };
      const { summary, logs, events } = await scan(config(dbPath, { llm }));
      assert.equal(summary.inserted, 3);
      assert.equal(summary.evaluated, 0);
      assert.equal(summary.eval_failed, 3);
      assert.deepEqual(summary.errors, ['IA: OpenAI necesita una API key.']);
      assert.equal(summary.headline(), 'Barrido: 3 nuevas · 0 evaluadas · 3 con error');
      assert.ok(logs.includes('[ia] OpenAI necesita una API key.'));
      assert.equal(events[events.length - 1].type, 'finished');
      const { jobs } = readJobs(dbPath);
      assert.equal(jobs.length, 3);
      assert.ok(jobs.every((j) => j.eval_status === 'pending' && j.verified_modality === null));
    } finally {
      tmp.cleanup();
    }
  });

  it('en modo mock el agente de búsqueda se omite pero cuenta en el progreso', async () => {
    const tmp = tempDir();
    try {
      const dbPath = tmp.file('scan.db');
      const { summary, logs, events } = await scan(
        config(dbPath, { filters: filters({ keywords: ['programador'], use_agent: true }) }),
      );
      assert.equal(summary.agent_leads, 0);
      assert.equal(summary.inserted, 3);
      assert.deepEqual(summary.errors, []);
      assert.ok(logs.includes('[agente] omitido: modo mock-ai activo'));
      assert.deepEqual(events[0], { type: 'progress', done: 0, total: 2 });
      const portalProgress = events.filter((e) => e.type === 'progress' && e.total === 2);
      assert.deepEqual(portalProgress[portalProgress.length - 1], { type: 'progress', done: 2, total: 2 });
      assert.ok(events.some((e) => e.type === 'stage' && e.stage === 'Agente de búsqueda web…'));
    } finally {
      tmp.cleanup();
    }
  });

  it('el agente sin proveedor configurado informa el motivo sin abortar el barrido', async () => {
    const tmp = tempDir();
    try {
      const dbPath = tmp.file('scan.db');
      const llm: LlmRuntime = {
        mock: false,
        provider: { id: 'openai', kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', apiKey: 'sk-test' },
        searchTool: { id: 'none', baseUrl: '', apiKey: '' },
      };
      const { summary, logs } = await scan(
        config(dbPath, { llm, filters: filters({ keywords: ['programador'], use_agent: true }) }),
      );
      // El agente se omite porque falta el modelo; la evaluación tampoco puede ejecutarse.
      assert.ok(logs.some((l) => /^\[agente\] aviso: agente omitido: Indica un modelo de OpenAI/.test(l)));
      assert.ok(summary.errors.some((e) => /^agente omitido: Indica un modelo de OpenAI/.test(e)));
      assert.equal(summary.agent_leads, 0);
      assert.equal(summary.scraped, 3);
      assert.equal(summary.eval_failed, 3);
    } finally {
      tmp.cleanup();
    }
  });
});

describe('runScan · agente de búsqueda y evaluación con proveedor real (fetch sustituido)', () => {
  it('ingesta los leads del agente como ofertas propias, las evalúa y las cuenta aparte', async () => {
    const tmp = tempDir();
    const originalFetch = globalThis.fetch;
    try {
      const seen: { url: string; body: Record<string, unknown> }[] = [];
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        seen.push({ url, body });
        if (url.startsWith('https://www.getonbrd.com/api/v0/search/jobs')) {
          return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.startsWith('https://api.tavily.com/search')) {
          return new Response(
            JSON.stringify({
              results: [
                { title: 'Dev Rust Remoto', url: 'https://jobs.example/rust-cl', content: 'Rust, 100% remoto desde Chile' },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.startsWith('https://fake.local/v1/chat/completions')) {
          const messages = body.messages as { role: string; content: string }[];
          const system = messages.find((m) => m.role === 'system')?.content ?? '';
          let content: string;
          if (system.includes('estratega de búsqueda')) {
            content = '{"queries":["programador rust chile"]}';
          } else if (system.includes('analista de ofertas')) {
            content = JSON.stringify({
              score: 91,
              modality: 'real_remote',
              modality_evidence: '100% remoto',
              modality_confidence: 0.9,
              summary: 'Encaja muy bien.',
              matched: ['rust'],
              missing: [],
              red_flags: [],
            });
          } else {
            content = JSON.stringify({
              leads: [
                { title: 'Dev Rust Remoto', company: 'Acme', url: 'https://jobs.example/rust-cl', snippet: 'Rust, 100% remoto desde Chile' },
                // No aparece en los resultados web: el agente debe descartarlo.
                { title: 'Rust Inventado', company: 'Falsa', url: 'https://jobs.example/inventado' },
              ],
            });
          }
          return new Response(JSON.stringify({ model: 'fake-model', choices: [{ message: { content } }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`URL inesperada en la prueba: ${url}`);
      }) as typeof fetch;

      const dbPath = tmp.file('agent.db');
      const llm: LlmRuntime = {
        mock: false,
        provider: { id: 'compatible', kind: 'openai-compatible', baseUrl: 'https://fake.local/v1', model: 'fake-model', apiKey: '' },
        searchTool: { id: 'tavily', baseUrl: '', apiKey: 'tv-test-key' },
      };
      const cfg = config(dbPath, {
        llm,
        mockScrape: false,
        filters: filters({ keywords: ['rust'], portals: ['getonboard'], use_agent: true, agent_max: 5 }),
      });
      const { summary, events, logs } = await scan(cfg);

      assert.deepEqual(summary.errors, []);
      assert.equal(summary.scraped, 1);
      assert.equal(summary.inserted, 1);
      assert.equal(summary.agent_leads, 1);
      assert.equal(summary.evaluated, 1);
      assert.equal(summary.eval_failed, 0);
      assert.equal(summary.headline(), 'Barrido: 1 nuevas (1 del agente) · 1 evaluadas');
      assert.ok(logs.includes('[agente] 1 consulta(s): programador rust chile'));
      assert.ok(logs.includes('[agente] 1 ofertas encontradas → 1 nuevas'));
      assert.ok(logs.includes('[agente] Otro compatible con OpenAI · pipeline de búsqueda'));

      // Progreso: 1 portal + 1 agente.
      assert.deepEqual(events[0], { type: 'progress', done: 0, total: 2 });
      const portalProgress = events.filter((e) => e.type === 'progress' && e.total === 2);
      const lastProgress = portalProgress[portalProgress.length - 1];
      assert.equal(lastProgress.type === 'progress' && lastProgress.done, 2);

      const { jobs, counts } = readJobs(dbPath);
      assert.equal(jobs.length, 1);
      const job = jobs[0];
      assert.equal(job.portal, 'agente');
      assert.equal(job.url, 'https://jobs.example/rust-cl');
      assert.equal(job.title, 'Dev Rust Remoto');
      assert.equal(job.company, 'Acme');
      assert.equal(job.eval_status, 'evaluated');
      assert.equal(job.eval_score, 91);
      assert.equal(job.eval_provider, 'compatible');
      assert.equal(job.eval_model, 'fake-model');
      assert.equal(job.verified_modality, 'real_remote');
      assert.equal(job.modality_evidence, '100% remoto');
      assert.equal(counts.real_remote, 1);

      // Se llamó a Tavily con la clave configurada y al proveedor OpenAI-compatible con su modelo.
      const tavily = seen.find((c) => c.url.startsWith('https://api.tavily.com/search'));
      assert.ok(tavily);
      assert.equal((tavily.body as { query: string }).query, 'programador rust chile');
      const llmCalls = seen.filter((c) => c.url.startsWith('https://fake.local/v1/chat/completions'));
      assert.equal(llmCalls.length, 3, 'consultas + extracción + evaluación');
      assert.ok(llmCalls.every((c) => c.body.model === 'fake-model'));
    } finally {
      globalThis.fetch = originalFetch;
      tmp.cleanup();
    }
  });

  it('un portal que responde 403 no aborta el barrido: queda registrado como aviso', async () => {
    const tmp = tempDir();
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: 'forbidden' }), { status: 403, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
      const dbPath = tmp.file('portal-error.db');
      const cfg = config(dbPath, {
        mockScrape: false,
        filters: filters({ keywords: ['programador'], portals: ['getonboard'] }),
      });
      const { summary, logs } = await scan(cfg);
      assert.equal(summary.scraped, 0);
      assert.equal(summary.inserted, 0);
      assert.equal(summary.errors.length, 1);
      assert.match(summary.errors[0], /^getonboard «programador»: HTTP 403/);
      assert.ok(logs.some((l) => /^\[aviso\] getonboard «programador»: HTTP 403/.test(l)));
      assert.ok(logs.includes('[barrido] 0 avisos obtenidos · 0 nuevos · 0 ya conocidos · 0 descartados por filtros'));
    } finally {
      globalThis.fetch = originalFetch;
      tmp.cleanup();
    }
  });
});

describe('ScanSummary.headline', () => {
  it('resume cada tipo de barrido sin sumar dos veces los leads del agente', () => {
    assert.equal(Summary.from({ inserted: 0, evaluated: 0 }).headline(), 'Barrido: 0 nuevas · 0 evaluadas');
    assert.equal(
      Summary.from({ inserted: 5, merged: 2, filtered: 3, evaluated: 5, agent_leads: 2 }).headline(),
      'Barrido: 5 nuevas (2 del agente) · 2 ya conocidas · 3 descartadas por filtros · 5 evaluadas',
    );
    assert.equal(
      Summary.from({ inserted: 1, evaluated: 1, eval_failed: 1 }).headline(),
      'Barrido: 1 nuevas · 1 evaluadas · 1 con error',
    );
    assert.equal(
      Summary.from({ eval_only: true, evaluated: 4, eval_failed: 2 }).headline(),
      'Reevaluación · 4 evaluadas · 2 con error',
    );
    assert.equal(Summary.from({ eval_only: true }).headline(), 'Reevaluación · 0 evaluadas');
  });
});
