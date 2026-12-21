//! Prompts y parsers de IA, evaluación con evidencia verificada, IA simulada y agente de búsqueda.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filterLeads, runAgentSearch } from '../src/core/ai/agentSearch.ts';
import { evaluateJob } from '../src/core/ai/evaluate.ts';
import { mockEvaluate, mockModality, mockTailor } from '../src/core/ai/mock.ts';
import {
  evaluationPrompt,
  extractLeadsPrompt,
  groundEvidence,
  leadFinderPrompt,
  parseEvaluation,
  parseLeads,
  parseProposal,
  parseQueries,
  queriesPrompt,
  tailoringPrompt,
} from '../src/core/ai/prompts.ts';
import { mockTailorOutcome, tailorCv } from '../src/core/cv/tailor.ts';
import type { LlmClient } from '../src/core/providers/types.ts';
import type { SearchTool } from '../src/core/providers/index.ts';
import type {
  AgentLead,
  AgentSearchRequest,
  CvProfileData,
  Job,
  JobEvaluation,
  SearchFilters,
  WebResult,
} from '../src/core/types.ts';
import { defaultFilters, emptyCvProfileData } from '../src/core/types.ts';

const NOW = '2026-05-01T00:00:00.000Z';

function job(over: Partial<Job> = {}): Job {
  return {
    id: 1,
    hash: 'h1',
    portal: 'getonboard',
    external_id: '1',
    url: 'https://www.getonbrd.com/empleos/1',
    title: 'Programador Backend Rust',
    company: 'Andes Fintech',
    location: 'Chile',
    modality_raw: 'Remoto',
    salary_text: null,
    salary_min: null,
    schedule: 'unknown',
    schedule_inferred: false,
    weekly_hours: null,
    contract: 'unknown',
    description: 'Buscamos programador con experiencia en Rust y PostgreSQL. 100% remoto.',
    tags: ['rust', 'backend'],
    published_at: null,
    scraped_at: NOW,
    eval_status: 'pending',
    eval_score: null,
    verified_modality: null,
    modality_evidence: null,
    modality_confidence: null,
    eval_summary: null,
    eval_matched: [],
    eval_missing: [],
    eval_red_flags: [],
    eval_provider: null,
    eval_model: null,
    eval_at: null,
    ...over,
  };
}

function filters(over: Partial<SearchFilters> = {}): SearchFilters {
  return { ...defaultFilters(), keywords: ['rust', 'backend'], ...over };
}

function fakeClient(reply: (system: string, user: string) => string, extra: Partial<LlmClient> = {}): LlmClient & { calls: { system: string; user: string; opts: unknown }[] } {
  const calls: { system: string; user: string; opts: unknown }[] = [];
  const client = {
    id: 'fake',
    label: 'Fake AI',
    model: 'fake-model',
    calls,
    async chat(messages: { role: string; content: string }[], opts?: unknown) {
      const system = messages.find((m) => m.role === 'system')?.content ?? '';
      const user = messages.find((m) => m.role === 'user')?.content ?? '';
      calls.push({ system, user, opts });
      return { text: reply(system, user), model: 'fake-model-2026', usage: { input: 1, output: 1 } };
    },
    async verify() {
      return { ok: true, detail: 'fake' };
    },
    ...extra,
  };
  // `extra` (Partial<LlmClient>) puede sobrescribir cualquier método; se confía en el resultado.
  return client as unknown as LlmClient & { calls: { system: string; user: string; opts: unknown }[] };
}

function agentReq(over: Partial<AgentSearchRequest> = {}): AgentSearchRequest {
  return {
    keywords: ['rust'],
    include_terms: [],
    exclude_terms: [],
    location: null,
    modality: 'all',
    maxLeads: 5,
    ...over,
  };
}

function evalObj(over: Partial<JobEvaluation> = {}): JobEvaluation {
  return {
    score: 70,
    modality: 'real_remote',
    modality_evidence: 'Modalidad 100% remoto',
    modality_confidence: 0.9,
    summary: 'Buen encaje.',
    matched: [],
    missing: [],
    red_flags: [],
    ...over,
  };
}

// ------------------------------------------------------------------ Evaluación

describe('parseEvaluation', () => {
  it('lee un JSON limpio y normaliza tipos', () => {
    const ev = parseEvaluation(
      JSON.stringify({
        score: 82.6,
        modality: 'real_remote',
        modality_evidence: '  100% remoto  ',
        modality_confidence: 0.9,
        summary: 'Buen encaje.',
        matched: ['rust', 'sql'],
        missing: 'inglés',
        red_flags: ['sueldo bajo'],
      }),
    );
    assert.equal(ev.score, 83);
    assert.equal(ev.modality, 'real_remote');
    assert.equal(ev.modality_evidence, '100% remoto');
    assert.equal(ev.modality_confidence, 0.9);
    assert.equal(ev.summary, 'Buen encaje.');
    assert.deepEqual(ev.matched, ['rust', 'sql']);
    assert.deepEqual(ev.missing, ['inglés']);
    assert.deepEqual(ev.red_flags, ['sueldo bajo']);
  });

  it('tolera cercas de código, texto alrededor y claves alternativas', () => {
    const ev = parseEvaluation(
      'Claro, aquí está:\n```json\n{"eval_score": 64, "verified_modality": "hybrid", "modality_confidence": 0.5, "redFlags": ["a", "b"], "summary": "x"}\n```\nEspero que sirva.',
    );
    assert.equal(ev.score, 64);
    assert.equal(ev.modality, 'hybrid');
    assert.deepEqual(ev.red_flags, ['a', 'b']);
    assert.equal(ev.modality_evidence, '');
  });

  it('acota puntaje y confianza, y clasifica modalidades desconocidas como unclear', () => {
    const alto = parseEvaluation('{"score": 250, "modality": "inventada", "modality_confidence": 7, "summary": 123}');
    assert.equal(alto.score, 100);
    assert.equal(alto.modality, 'unclear');
    assert.equal(alto.modality_confidence, 1);
    assert.equal(alto.summary, '123');

    const bajo = parseEvaluation('{"score": -20, "modality": "onsite", "modality_confidence": -1}');
    assert.equal(bajo.score, 0);
    assert.equal(bajo.modality, 'onsite');
    assert.equal(bajo.modality_confidence, 0);

    const vacio = parseEvaluation('{}');
    assert.deepEqual(vacio, evalObj({ score: 0, modality: 'unclear', modality_evidence: '', modality_confidence: 0, summary: '' }));
    const raro = parseEvaluation('{"score": "no-numero", "modality_confidence": "x"}');
    assert.equal(raro.score, 0);
    assert.equal(raro.modality_confidence, 0);
  });

  it('recorta listas largas y textos enormes', () => {
    const ev = parseEvaluation(
      JSON.stringify({
        modality: 'onsite',
        matched: Array.from({ length: 20 }, (_, i) => `m${i}`),
        missing: Array.from({ length: 20 }, (_, i) => `x${i}`),
        red_flags: Array.from({ length: 20 }, (_, i) => `r${i}`),
        summary: 'a'.repeat(1000),
        modality_evidence: 'b'.repeat(500),
      }),
    );
    assert.equal(ev.matched.length, 12);
    assert.equal(ev.missing.length, 12);
    assert.equal(ev.red_flags.length, 8);
    assert.equal(ev.summary.length, 600);
    assert.ok(ev.summary.endsWith('…'));
    assert.equal(ev.modality_evidence.length, 300);
  });

  it('lanza error si la respuesta no contiene JSON', () => {
    assert.throws(() => parseEvaluation('Lo siento, no puedo evaluar esta oferta.'), /no contiene JSON válido/);
  });
});

describe('groundEvidence', () => {
  const description =
    'Buscamos desarrollador backend. Modalidad 100% remoto, teletrabajo desde cualquier lugar de Chile. Oficinas en Santiago.';

  it('acepta la cita si aparece literalmente en el aviso (ignorando mayúsculas, tildes y puntuación)', () => {
    const ev = evalObj({ modality_evidence: 'modalidad 100% REMOTO — teletrabajo desde cualquier lugar de Chile', modality_confidence: 0.9 });
    const out = groundEvidence(ev, { title: 'Programador', modality_raw: null, description });
    assert.equal(out, ev);
    assert.equal(out.modality_evidence, 'modalidad 100% REMOTO — teletrabajo desde cualquier lugar de Chile');
    assert.equal(out.modality_confidence, 0.9);
  });

  it('ignora puntos suspensivos al inicio y al final de la cita', () => {
    const ev = evalObj({ modality_evidence: '…100% remoto, teletrabajo…', modality_confidence: 0.8 });
    const out = groundEvidence(ev, { title: 'Programador', modality_raw: null, description });
    assert.equal(out.modality_evidence, '…100% remoto, teletrabajo…');
    assert.equal(out.modality_confidence, 0.8);
  });

  it('busca la oración literal con la palabra clave de modalidad y baja la confianza a 0.6 como máximo', () => {
    const ev = evalObj({ modality: 'hybrid', modality_evidence: 'una frase que el modelo inventó por completo', modality_confidence: 0.95 });
    const out = groundEvidence(ev, {
      title: 'Dev',
      modality_raw: null,
      description: 'Buscamos dev. Esquema híbrido: 3 días de teletrabajo y 2 presenciales. Beneficios varios.',
    });
    assert.equal(out.modality_evidence, 'Esquema híbrido: 3 días de teletrabajo y 2 presenciales.');
    assert.equal(out.modality_confidence, 0.6);
  });

  it('no acepta citas de menos de 8 caracteres y prefiere la oración real', () => {
    const ev = evalObj({ modality: 'real_remote', modality_evidence: 'remoto', modality_confidence: 0.9 });
    const out = groundEvidence(ev, {
      title: 'Dev',
      modality_raw: null,
      description: 'Buscamos dev. Modalidad 100% remoto. Beneficios.',
    });
    assert.equal(out.modality_evidence, 'Modalidad 100% remoto.');
    assert.equal(out.modality_confidence, 0.6);
  });

  it('no sube una confianza que ya era baja', () => {
    const ev = evalObj({ modality: 'hybrid', modality_evidence: 'inventada de verdad', modality_confidence: 0.4 });
    const out = groundEvidence(ev, { title: 'Dev', modality_raw: null, description: 'Esquema híbrido con días en oficina.' });
    assert.equal(out.modality_confidence, 0.4);
    assert.match(out.modality_evidence, /híbrido/);
  });

  it('deja la evidencia vacía y la confianza en 0.35 o menos si no encuentra nada', () => {
    const ev = evalObj({ modality: 'onsite', modality_evidence: 'cita totalmente inventada', modality_confidence: 0.9 });
    const out = groundEvidence(ev, { title: 'Dev', modality_raw: null, description: 'Trabajo desde cualquier lugar. Buen ambiente.' });
    assert.equal(out.modality_evidence, '');
    assert.equal(out.modality_confidence, 0.35);
    assert.equal(out.summary, ev.summary);

    const ev2 = evalObj({ modality: 'unclear', modality_evidence: 'otra cita inventada', modality_confidence: 0.2 });
    const out2 = groundEvidence(ev2, { title: 'Dev', modality_raw: null, description: 'Buen ambiente laboral.' });
    assert.equal(out2.modality_evidence, '');
    assert.equal(out2.modality_confidence, 0.2);
  });

  it('considera el título y la modalidad informada como parte del texto del aviso', () => {
    const ev = evalObj({ modality: 'onsite', modality_evidence: 'Dev · Presencial', modality_confidence: 0.9 });
    const out = groundEvidence(ev, { title: 'Dev', modality_raw: 'Presencial', description: 'Trabajo presencial en oficina.' });
    assert.equal(out, ev);
    assert.equal(out.modality_evidence, 'Dev · Presencial');
    assert.equal(out.modality_confidence, 0.9);
  });
});

describe('evaluationPrompt', () => {
  it('incluye la oferta, las preferencias y las reglas de evidencia', () => {
    const f = filters({ include_terms: ['remoto'], exclude_terms: ['ventas'], blacklist_companies: ['Malos SpA'], location: 'Santiago', min_salary: 1_500_000, modality: 'remote_only' });
    const { system, user } = evaluationPrompt(job({ salary_text: 'CLP 2.000.000', description: 'x'.repeat(7000) }), f);
    assert.match(system, /modality_evidence.*CITA TEXTUAL EXACTA/);
    assert.match(system, /real_remote/);
    assert.match(system, /Responde SOLO con un objeto JSON/);
    assert.match(user, /^OFERTA\nPortal: getonboard\nTítulo: Programador Backend Rust\nEmpresa: Andes Fintech/);
    assert.match(user, /Ubicación informada: Chile/);
    assert.match(user, /Modalidad informada por el aviso: Remoto/);
    assert.match(user, /Sueldo informado: CLP 2\.000\.000/);
    assert.match(user, /Etiquetas: rust, backend/);
    assert.match(user, /\[…texto recortado…\]/);
    assert.ok(!user.includes('x'.repeat(6001)), 'la descripción debe recortarse a 6000 caracteres');
    assert.match(user, /Palabras clave: rust, backend/);
    assert.match(user, /Términos de inclusión: remoto/);
    assert.match(user, /Términos de exclusión: ventas/);
    assert.match(user, /Empresas en blacklist: Malos SpA/);
    assert.match(user, /Ubicación deseada: Santiago/);
    assert.match(user, /Sueldo mínimo \(CLP\/mes\): 1500000/);
    assert.match(user, /Modalidad deseada: .*[Rr]emoto/);
  });

  it('muestra marcadores cuando faltan datos', () => {
    const { user } = evaluationPrompt(
      job({ location: null, modality_raw: null, salary_text: null, tags: [], description: '' }),
      filters({ keywords: [], include_terms: [], exclude_terms: [], blacklist_companies: [], location: null, min_salary: null }),
    );
    assert.match(user, /Ubicación informada: \(no informada\)/);
    assert.match(user, /Modalidad informada por el aviso: \(no informada\)/);
    assert.match(user, /Sueldo informado: \(no informado\)/);
    assert.match(user, /Etiquetas: \(ninguna\)/);
    assert.match(user, /\(sin descripción\)/);
    assert.match(user, /Palabras clave: \(ninguna\)/);
    assert.match(user, /Términos de inclusión: \(ninguno\)/);
    assert.match(user, /Empresas en blacklist: \(ninguna\)/);
    assert.match(user, /Ubicación deseada: \(indiferente\)/);
    assert.match(user, /Sueldo mínimo \(CLP\/mes\): \(no exigido\)/);
  });
});

describe('evaluateJob', () => {
  it('llama al cliente con JSON, verifica la evidencia y devuelve el modelo real', async () => {
    const client = fakeClient(() =>
      JSON.stringify({
        score: 88,
        modality: 'real_remote',
        modality_evidence: 'trabajo 100% remoto desde cualquier lugar',
        modality_confidence: 0.9,
        summary: 'Encaja bien.',
        matched: ['rust'],
        missing: [],
        red_flags: [],
      }),
    );
    const out = await evaluateJob(client, job(), filters());
    assert.equal(out.model, 'fake-model-2026');
    assert.equal(out.evaluation.score, 88);
    assert.equal(out.evaluation.modality, 'real_remote');
    // La cita no está en el aviso → se reemplaza por la oración real y baja la confianza.
    assert.equal(out.evaluation.modality_evidence, '100% remoto.');
    assert.equal(out.evaluation.modality_confidence, 0.6);
    assert.equal(client.calls.length, 1);
    assert.deepEqual(client.calls[0].opts, { json: true, temperature: 0, maxTokens: 900, signal: undefined });
    assert.match(client.calls[0].user, /Título: Programador Backend Rust/);
  });

  it('usa el modelo del cliente si la respuesta no informa uno', async () => {
    const client: LlmClient = {
      id: 'fake',
      label: 'Fake AI',
      model: 'modelo-config',
      chat: async () => ({
        text: '{"score": 10, "modality": "onsite", "modality_evidence": "presencial", "modality_confidence": 0.8, "summary": "x"}',
        model: '',
      }),
      verify: async () => ({ ok: true, detail: 'fake' }),
    };
    const out = await evaluateJob(client, job({ description: 'Trabajo presencial en oficina.' }), filters());
    assert.equal(out.model, 'modelo-config');
    assert.equal(out.evaluation.modality, 'onsite');
    // La cita textual que devolvió el modelo existe en el aviso y se conserva tal cual.
    assert.equal(out.evaluation.modality_evidence, 'presencial');
  });
});

// ------------------------------------------------------------------ Agente de búsqueda

describe('parseLeads', () => {
  it('valida, canonicaliza y deduplica leads, y descarta buscadores, portadas y listados', () => {
    const text = JSON.stringify({
      leads: [
        { title: 'Dev Rust', company: 'ACME', url: 'https://jobs.example/cl/dev-rust?utm_source=news&ref=tw', location: 'Remoto', modality_hint: 'remoto', salary_text: '$2M', published_at: '2026-04-01', snippet: 'Encaja por Rust' },
        { title: 'Dev Rust (duplicado)', company: 'ACME', url: 'https://jobs.example/cl/dev-rust?utm_medium=mail#apply' },
        { title: 'Búsqueda Google', url: 'https://www.google.com/search?q=dev+rust' },
        { title: 'Búsqueda Bing', url: 'https://www.bing.com/search?q=dev+rust' },
        { title: 'Portada GetOnBoard', url: 'https://www.getonbrd.com/empleos' },
        { title: 'Listado LinkedIn', url: 'https://www.linkedin.com/jobs/search/?keywords=rust' },
        { title: 'Sin http', url: 'ftp://jobs.example/x' },
        { title: 'URL inválida', url: 'no-es-una-url' },
        { title: 'Sin URL' },
        { url: 'https://jobs.example/sin-titulo' },
        { position: 'Backend Go', company_name: 'Beta', link: 'https://jobs.example/empleos/backend-go-2026', description: 'Descripción de respaldo' },
      ],
    });
    const leads = parseLeads(text, 10);
    assert.equal(leads.length, 2);
    assert.deepEqual(leads[0], {
      title: 'Dev Rust',
      company: 'ACME',
      url: 'https://jobs.example/cl/dev-rust',
      location: 'Remoto',
      modality_hint: 'remoto',
      salary_text: '$2M',
      published_at: '2026-04-01',
      snippet: 'Encaja por Rust',
    });
    assert.equal(leads[1].title, 'Backend Go');
    assert.equal(leads[1].company, 'Beta');
    assert.equal(leads[1].url, 'https://jobs.example/empleos/backend-go-2026');
    assert.equal(leads[1].snippet, 'Descripción de respaldo');
    assert.equal(leads[1].location, null);
  });

  it('completa valores por defecto y respeta el máximo', () => {
    const leads = parseLeads(
      JSON.stringify({
        leads: [
          { title: 'A', url: 'https://jobs.example/a' },
          { title: 'B', url: 'https://jobs.example/b' },
          { title: 'C', url: 'https://jobs.example/c' },
        ],
      }),
      2,
    );
    assert.deepEqual(leads.map((l) => l.title), ['A', 'B']);
    assert.equal(leads[0].company, 'Empresa no informada');
    assert.equal(leads[0].modality_hint, null);
    assert.equal(leads[0].snippet, null);
  });

  it('acepta un array directo o la clave «offers» y descarta elementos no objeto', () => {
    assert.deepEqual(parseLeads('["texto", {"title":"A","url":"https://jobs.example/a"}]', 5).map((l) => l.title), ['A']);
    assert.deepEqual(parseLeads('{"offers":[{"title":"B","url":"https://jobs.example/b"}]}', 5).map((l) => l.title), ['B']);
    assert.deepEqual(parseLeads('{"leads": []}', 5), []);
    assert.throws(() => parseLeads('sin json', 5), /no contiene JSON válido/);
  });

  it('recorta textos demasiado largos', () => {
    const lead = parseLeads(
      JSON.stringify({ leads: [{ title: 'T'.repeat(300), company: 'C'.repeat(300), url: 'https://jobs.example/largo', snippet: 'S'.repeat(900) }] }),
      5,
    )[0];
    assert.equal(lead.title.length, 200);
    assert.equal(lead.company.length, 120);
    assert.equal(lead.snippet?.length, 600);
  });
});

describe('parseQueries y prompts del agente', () => {
  it('parseQueries acepta objeto, array, recorta a 5 y devuelve [] si no hay JSON', () => {
    assert.deepEqual(parseQueries('{"queries":["uno","dos"]}'), ['uno', 'dos']);
    assert.deepEqual(parseQueries('["a","b","c","d","e","f","g"]'), ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(parseQueries('{"queries":"solo una"}'), ['solo una']);
    assert.deepEqual(parseQueries('sin json por aquí'), []);
    assert.deepEqual(parseQueries('{"queries":[1, 2, ""]}'), ['1', '2']);
  });

  it('leadFinderPrompt incluye palabras clave, filtros, máximo y fecha de hoy', () => {
    const { system, user } = leadFinderPrompt(agentReq({ keywords: ['rust', 'backend'], include_terms: ['remoto'], exclude_terms: ['ventas'], location: 'Chile', modality: 'remote_only', maxLeads: 7 }));
    assert.match(system, /Devuelve como máximo 7 ofertas/);
    assert.match(system, /nunca contestes de memoria/);
    assert.match(user, /Palabras clave: rust, backend/);
    assert.match(user, /Deben contener alguno de: remoto/);
    assert.match(user, /Descartar si mencionan: ventas/);
    assert.match(user, /Ubicación: Chile/);
    assert.match(user, new RegExp(new Date().toISOString().slice(0, 10).replace(/-/g, '\\-')));
    assert.match(user, /Fecha de hoy: \d{4}-\d{2}-\d{2}/);
  });

  it('queriesPrompt y extractLeadsPrompt numeran los resultados', () => {
    const q = queriesPrompt(agentReq({ include_terms: [], exclude_terms: [] }));
    assert.match(q.system, /\{"queries"/);
    assert.match(q.user, /Términos que deben aparecer: \(sin requisito\)/);
    assert.match(q.user, /Términos a evitar: \(ninguno\)/);

    const results: WebResult[] = [
      { title: 'Aviso 1', url: 'https://jobs.example/1', snippet: 'resumen uno', source: 'tavily' },
      { title: 'Aviso 2', url: 'https://jobs.example/2', snippet: 'resumen dos', source: 'tavily' },
    ];
    const e = extractLeadsPrompt(results, agentReq({ maxLeads: 4 }));
    assert.match(e.system, /Máximo 4 ofertas/);
    assert.match(e.user, /RESULTADOS DE BÚSQUEDA \(2\):/);
    assert.match(e.user, /1\. Aviso 1\n   https:\/\/jobs\.example\/1\n   resumen uno/);
    assert.match(e.user, /2\. Aviso 2/);
    assert.match(e.user, /Términos a evitar: \(ninguno\)/);
  });
});

describe('filterLeads', () => {
  it('conserva solo los leads cuyo título, empresa, resumen o ubicación coinciden con alguna palabra clave', () => {
    const mk = (title: string, company = '', snippet: string | null = null, location: string | null = null): AgentLead => ({
      title,
      company,
      url: 'https://jobs.example/' + Math.random().toString(36).slice(2),
      location,
      modality_hint: null,
      salary_text: null,
      published_at: null,
      snippet,
    });
    const leads = [
      mk('Rust Developer'),
      mk('Desarrollador', 'Python Corp'),
      mk('Backend', 'ACME', 'Trabajarás con Rust'),
      mk('Ingeniero', 'ACME', null, 'Remoto (Rust team)'),
      mk('Cocinero'),
      mk('Programador', 'Rustikal SpA'),
    ];
    const out = filterLeads(leads, agentReq({ keywords: ['rust'] }));
    assert.deepEqual(out.map((l) => l.title), ['Rust Developer', 'Backend', 'Ingeniero', 'Programador']);
  });

  it('sin palabras clave no conserva nada', () => {
    const lead: AgentLead = { title: 'Rust Dev', company: 'ACME', url: 'https://jobs.example/1', location: null, modality_hint: null, salary_text: null, published_at: null, snippet: null };
    assert.deepEqual(filterLeads([lead], agentReq({ keywords: [] })), []);
  });
});

describe('runAgentSearch', () => {
  it('vía nativa: usa client.searchLeads, filtra por palabras clave y acota maxLeads a 12', async () => {
    const seen: AgentSearchRequest[] = [];
    const client = fakeClient(() => '', {
      searchLeads: async (r) => {
        seen.push(r);
        return [
          { title: 'Rust Developer', company: 'ACME', url: 'https://jobs.example/rust', location: null, modality_hint: null, salary_text: null, published_at: null, snippet: null },
          { title: 'Cocinero', company: 'Resto', url: 'https://jobs.example/cook', location: null, modality_hint: null, salary_text: null, published_at: null, snippet: null },
        ];
      },
    });
    const logs: string[] = [];
    const out = await runAgentSearch(agentReq({ maxLeads: 50 }), { client, log: (l) => logs.push(l) });
    assert.equal(out.via, 'native');
    assert.deepEqual(out.errors, []);
    assert.deepEqual(out.leads.map((l) => l.title), ['Rust Developer']);
    assert.equal(seen[0].maxLeads, 12);
    assert.equal(client.calls.length, 0);
    assert.deepEqual(logs, ['[agente] búsqueda nativa con Fake AI: 2 leads']);
  });

  it('vía nativa: si falla y no hay alternativa, informa el error', async () => {
    const client = fakeClient(() => '', {
      searchLeads: async () => {
        throw new Error('HTTP 400: herramienta no soportada');
      },
    });
    const out = await runAgentSearch(agentReq(), { client });
    assert.equal(out.via, 'none');
    assert.deepEqual(out.leads, []);
    assert.equal(out.errors.length, 1);
    assert.match(out.errors[0], /^agente \(Fake AI\): HTTP 400: herramienta no soportada/);
  });

  it('vía nativa: si falla pero hay searchTool, continúa por el pipeline', async () => {
    const client = fakeClient((system) => {
      if (system.includes('estratega')) return '{"queries":["rust chile"]}';
      return '{"leads":[{"title":"Rust Dev","company":"ACME","url":"https://jobs.example/rust"}]}';
    }, {
      searchLeads: async () => {
        throw new Error('nativo caído');
      },
    });
    const toolCalls: string[] = [];
    const searchTool: SearchTool = {
      id: 'tavily',
      label: 'Tavily',
      search: async (r) => {
        toolCalls.push(r.query);
        return [{ title: 'Rust Dev', url: 'https://jobs.example/rust', snippet: 'remoto', source: 'tavily' }];
      },
    };
    const out = await runAgentSearch(agentReq(), { client, searchTool });
    assert.equal(out.via, 'pipeline');
    assert.deepEqual(out.leads.map((l) => l.url), ['https://jobs.example/rust']);
    assert.ok(out.errors.some((e) => /nativo caído/.test(e)));
    assert.deepEqual(toolCalls, ['rust chile']);
  });

  it('pipeline: el LLM propone consultas, se busca con la herramienta y se extraen solo leads con URL presente en los resultados', async () => {
    const queries = ['rust chile', 'rust remote'];
    let step = 0;
    const client = fakeClient((system) => {
      if (system.includes('estratega')) {
        step++;
        return '```json\n{"queries":["rust chile","rust remote"]}\n```';
      }
      return JSON.stringify({
        leads: [
          { title: 'Rust Dev Chile', company: 'ACME', url: 'https://jobs.example/rust-cl?utm_source=x', snippet: 'Rust remoto' },
          { title: 'Rust Inventado', company: 'Fake', url: 'https://jobs.example/no-existe', snippet: 'Rust' },
          { title: 'Cocinero Rust', company: 'Resto', url: 'https://jobs.example/cook', snippet: 'Rust' },
        ],
      });
    });
    const searchQueries: string[] = [];
    const searchTool: SearchTool = {
      id: 'tavily',
      label: 'Tavily',
      search: async (r) => {
        searchQueries.push(r.query);
        if (r.query === 'rust chile') {
          return [
            { title: 'Rust Dev Chile', url: 'https://jobs.example/rust-cl?utm_source=x', snippet: 'remoto', source: 'tavily' },
            { title: 'Duplicado', url: 'https://jobs.example/rust-cl?utm_source=y', snippet: 'remoto', source: 'tavily' },
            { title: 'Cocinero Rust', url: 'https://jobs.example/cook', snippet: 'cocina', source: 'tavily' },
          ];
        }
        return [{ title: 'Rust Dev Chile', url: 'https://jobs.example/rust-cl', snippet: 'otra vez', source: 'tavily' }];
      },
    };
    const out = await runAgentSearch(agentReq(), { client, searchTool });
    assert.equal(out.via, 'pipeline');
    assert.deepEqual(out.errors, []);
    // «cook» también está en los resultados de búsqueda, así que el filtro por URL lo conserva.
    assert.deepEqual(out.leads.map((l) => l.url), ['https://jobs.example/rust-cl', 'https://jobs.example/cook']);
    assert.deepEqual(searchQueries, queries);
    assert.equal(client.calls.length, 2);
    // El prompt de extracción recibe los resultados ya deduplicados (2 únicos de 4).
    assert.match(client.calls[1].user, /RESULTADOS DE BÚSQUEDA \(2\):/);
    assert.equal(client.calls[0].opts && (client.calls[0].opts as { json?: boolean }).json, true);
  });

  it('pipeline: si el modelo no propone consultas usa el plan B y si no hay resultados no llama a extraer', async () => {
    const client = fakeClient(() => 'no tengo ideas');
    const searchQueries: string[] = [];
    const searchTool: SearchTool = {
      id: 'tavily',
      label: 'Tavily',
      search: async (r) => {
        searchQueries.push(r.query);
        return [];
      },
    };
    const out = await runAgentSearch(agentReq({ keywords: ['rust', 'backend'] }), { client, searchTool });
    assert.equal(out.via, 'pipeline');
    assert.deepEqual(out.leads, []);
    assert.deepEqual(out.errors, []);
    assert.equal(searchQueries.length, 2);
    assert.match(searchQueries[0], /^rust backend ofertas de empleo \d{4}$/);
    assert.equal(searchQueries[1], 'rust backend remote job');
    assert.equal(client.calls.length, 1, 'sin resultados no hay paso de extracción');
  });

  it('pipeline: usa client.webSearch si existe aunque haya searchTool, y acumula errores de búsqueda sin abortar', async () => {
    const webQueries: string[] = [];
    const client = fakeClient((system) => {
      if (system.includes('estratega')) return '{"queries":["q1","q2"]}';
      return '{"leads":[{"title":"Rust Dev","url":"https://jobs.example/rust","company":"ACME"}]}';
    }, {
      webSearch: async (r) => {
        webQueries.push(r.query);
        if (r.query === 'q1') throw new Error('cuota agotada');
        return [{ title: 'Rust Dev', url: 'https://jobs.example/rust', snippet: 'Rust', source: 'native' }];
      },
    });
    const searchTool: SearchTool = {
      id: 'tavily',
      label: 'Tavily',
      search: async () => {
        throw new Error('no debería usarse');
      },
    };
    const out = await runAgentSearch(agentReq(), { client, searchTool });
    assert.equal(out.via, 'pipeline');
    assert.deepEqual(webQueries, ['q1', 'q2']);
    assert.equal(out.leads.length, 1);
    assert.equal(out.leads[0].company, 'ACME');
    assert.equal(out.errors.length, 1);
    assert.match(out.errors[0], /^búsqueda «q1»: cuota agotada/);
  });

  it('sin búsqueda nativa ni herramienta devuelve via none con una explicación', async () => {
    const client = fakeClient(() => '{}');
    const out = await runAgentSearch(agentReq(), { client });
    assert.equal(out.via, 'none');
    assert.deepEqual(out.leads, []);
    assert.equal(out.errors.length, 1);
    assert.match(out.errors[0], /no tiene búsqueda web nativa y no hay herramienta de búsqueda configurada/);
    assert.equal(client.calls.length, 0);
  });

  it('si el paso de extracción falla devuelve via none con el error', async () => {
    const client = fakeClient((system) => {
      if (system.includes('estratega')) return '{"queries":["q1"]}';
      throw new Error('respuesta corrupta');
    });
    const searchTool: SearchTool = {
      id: 'tavily',
      label: 'Tavily',
      search: async () => [{ title: 'Rust', url: 'https://jobs.example/rust', snippet: 'Rust', source: 'tavily' }],
    };
    const out = await runAgentSearch(agentReq(), { client, searchTool });
    assert.equal(out.via, 'none');
    assert.deepEqual(out.leads, []);
    assert.deepEqual(out.errors, ['agente: respuesta corrupta']);
  });

  it('normaliza maxLeads mínimo a 1', async () => {
    const seen: AgentSearchRequest[] = [];
    const client = fakeClient(() => '', {
      searchLeads: async (r) => {
        seen.push(r);
        return [];
      },
    });
    await runAgentSearch(agentReq({ maxLeads: 0 }), { client });
    assert.equal(seen[0].maxLeads, 1);
  });
});

// ------------------------------------------------------------------ IA simulada

describe('mockModality', () => {
  const m = (text: string, modality_raw: string | null = null) => mockModality({ title: 'Dev', description: text, modality_raw });

  it('reconoce remoto real con evidencia literal', () => {
    const r = m('Buscamos dev. Modalidad 100% remoto, teletrabajo desde Chile. Beneficios.');
    assert.equal(r.modality, 'real_remote');
    assert.equal(r.evidence, 'Modalidad 100% remoto, teletrabajo desde Chile.');
    assert.equal(r.confidence, 0.85);
  });

  it('detecta híbrido antes que cualquier otra señal', () => {
    const r = m('Esquema híbrido: 3 días de teletrabajo y 2 días presenciales en oficina. 100% remoto no es.');
    assert.equal(r.modality, 'hybrid');
    assert.match(r.evidence, /híbrido/i);
    assert.equal(r.confidence, 0.85);

    const r2 = m('Trabajamos 2 días remotos y el resto en la oficina.');
    assert.equal(r2.modality, 'hybrid');
  });

  it('marca falso remoto cuando se anuncia remoto pero exige presencialidad', () => {
    const r = m('El aviso indica modalidad remota, pero se requiere asistir dos veces por semana a la oficina en Santiago.');
    assert.equal(r.modality, 'fake_remote');
    assert.match(r.evidence, /asistir dos veces por semana a la oficina/);
    assert.equal(r.confidence, 0.6);
  });

  it('marca falso remoto si hay señal de remoto y también presencial sin matiz de 100%', () => {
    const r = m('Trabajo remoto con reuniones presenciales mensuales.');
    assert.equal(r.modality, 'fake_remote');
    assert.equal(r.confidence, 0.55);
  });

  it('un 100% remoto con un encuentro presencial opcional sigue siendo remoto real', () => {
    const r = m('100% remoto, con una reunión trimestral presencial en Santiago (gastos pagados).');
    assert.equal(r.modality, 'real_remote');
    assert.equal(r.confidence, 0.85);
  });

  it('clasifica presencial, remoto sin énfasis y sin clasificar', () => {
    const onsite = m('Trabajo presencial en oficina en Concepción, jornada completa.');
    assert.equal(onsite.modality, 'onsite');
    assert.match(onsite.evidence, /presencial/);
    assert.equal(onsite.confidence, 0.8);

    const plain = m('Puedes trabajar desde casa cuando quieras.');
    assert.equal(plain.modality, 'real_remote');
    assert.equal(plain.confidence, 0.45);

    const unclear = m('Buscamos personas proactivas con ganas de aprender.');
    assert.deepEqual(unclear, { modality: 'unclear', evidence: '', confidence: 0.2 });
  });

  it('usa la modalidad informada como parte del texto analizado', () => {
    const r = m('Descripción neutra sin pistas.', 'Presencial');
    assert.equal(r.modality, 'onsite');
    assert.equal(r.evidence, 'Presencial');
  });

  it('remoto + presencial cuando la modalidad informada es presencial se vuelve fake_remote', () => {
    const r = m('Trabajo remoto los viernes y presencial el resto.', 'Presencial');
    assert.equal(r.modality, 'fake_remote');
  });

  it('un remoto sin énfasis con obligación de asistir a la oficina también es falso remoto', () => {
    const r = m('Remoto, pero debes asistir a la oficina una vez por semana.');
    assert.equal(r.modality, 'fake_remote');
    assert.equal(r.evidence, 'Remoto, pero debes asistir a la oficina una vez por semana.');
    assert.equal(r.confidence, 0.6);
  });
});

describe('mockEvaluate', () => {
  it('puntúa según coincidencias, exclusiones, blacklist, sueldo y modalidad', () => {
    const j = job({ title: 'Programador Backend Rust', description: '100% remoto. Stack Rust y PostgreSQL.', salary_min: 2_000_000, location: 'Remoto · Chile' });
    const f = filters({ include_terms: ['postgresql'], exclude_terms: ['ventas'], blacklist_companies: ['Otra'], location: 'Chile', min_salary: 1_500_000, modality: 'remote_only' });
    const ev = mockEvaluate(j, f);
    // base 35 + rust 15 + backend 15 + postgresql 8 + sueldo 8 + ubicación 5 + remoto real 6 = 92
    assert.equal(ev.score, 92);
    assert.equal(ev.modality, 'real_remote');
    assert.deepEqual(ev.matched, ['rust', 'backend', 'postgresql', 'sueldo sobre el mínimo', 'ubicación compatible']);
    assert.deepEqual(ev.missing, []);
    assert.deepEqual(ev.red_flags, []);
    assert.match(ev.summary, /^Evaluación simulada: modalidad real remote; coinciden rust, backend, postgresql, sueldo sobre el mínimo\.$/);
  });

  it('resta por palabras clave ausentes, términos de exclusión, blacklist, sueldo bajo y modalidad no deseada', () => {
    const j = job({
      title: 'Ejecutivo de ventas',
      company: 'Malos SpA',
      modality_raw: 'Presencial',
      description: 'Trabajo presencial en oficina. Sueldo en comisiones.',
      tags: [],
      salary_min: 600_000,
      location: 'Concepción',
    });
    // base 35 -5 rust -5 backend -25 ventas -40 blacklist -15 sueldo +0 ubicación distinta (no resta) -10 modalidad = -65 → 0
    const ev = mockEvaluate(j, filters({ exclude_terms: ['ventas'], blacklist_companies: ['malos'], location: 'Santiago', min_salary: 1_500_000, modality: 'remote_only' }));
    assert.equal(ev.score, 0);
    assert.equal(ev.modality, 'onsite');
    assert.deepEqual(ev.missing, ['rust', 'backend', 'ubicación distinta']);
    assert.ok(ev.red_flags.some((r) => /términos de exclusión/.test(r)));
    assert.ok(ev.red_flags.some((r) => /empresa en blacklist: malos/.test(r)));
    assert.ok(ev.red_flags.includes('sueldo informado bajo el mínimo'));
    assert.equal(ev.matched.length, 0);
  });

  it('agrega avisos cuando falta sueldo, la modalidad no es explícita o es falso remoto', () => {
    const sinSueldo = mockEvaluate(job({ description: 'Buscamos dev.', modality_raw: null }), filters({ modality: 'all' }));
    assert.ok(!sinSueldo.missing.includes('sueldo no informado'), 'sin min_salary no se exige sueldo');
    assert.ok(sinSueldo.red_flags.includes('modalidad no explícita en el aviso'));
    assert.match(sinSueldo.summary, /modalidad sin clasificar/);

    const conMin = mockEvaluate(job({ description: 'Buscamos dev.', modality_raw: null, salary_min: null }), filters({ min_salary: 1_000_000, modality: 'all' }));
    assert.ok(conMin.missing.includes('sueldo no informado'));
    assert.ok(!conMin.matched.includes('sueldo sobre el mínimo'));

    const falso = mockEvaluate(job({ description: 'Remoto, pero debes asistir a la oficina dos veces por semana.' }), filters({ modality: 'remote_only' }));
    assert.ok(falso.red_flags.includes('se anuncia remoto pero pide presencialidad'));
    assert.match(falso.summary, /modalidad fake remote/);
  });

  it('una ubicación remota del aviso es compatible con cualquier ubicación deseada', () => {
    const ev = mockEvaluate(job({ location: 'Remoto · LatAm', description: '100% remoto.' }), filters({ location: 'Santiago' }));
    assert.ok(ev.matched.includes('ubicación compatible'));
  });

  it('limita las listas y el resumen a los topes de la interfaz', () => {
    const many = Array.from({ length: 20 }, (_, i) => `termino${i}`);
    const j = job({ title: 'Nada', description: 'Nada', tags: [], company: 'Genérica', location: 'Lima' });
    const ev = mockEvaluate(j, filters({ keywords: many, include_terms: [], modality: 'all' }));
    assert.equal(ev.missing.length, 12);
    assert.ok(ev.matched.length <= 12);
    assert.ok(ev.red_flags.length <= 8);
  });
});

describe('mockTailor y tailorCv', () => {
  const base: CvProfileData = {
    ...emptyCvProfileData(),
    full_name: 'Ana Pérez',
    summary: 'Resumen base',
    skills: ['Rust', 'SQL'],
    experience: [{ role: 'Dev', company: 'ACME', period: '2022 - 2024', bullets: ['Hice APIs'] }],
  };

  it('mockTailor no cambia el contenido y lo explica en las notas', () => {
    const p = mockTailor(base, { title: 'Dev Rust', company: 'Zeta' });
    assert.equal(p.summary, 'Resumen base');
    assert.deepEqual(p.skills_order, ['Rust', 'SQL']);
    assert.deepEqual(p.experience[0].bullets, ['Hice APIs']);
    assert.match(p.notes, /Modo simulado: no se adaptó el CV a «Dev Rust» en Zeta/);
    p.experience[0].bullets.push('otra');
    assert.deepEqual(base.experience[0].bullets, ['Hice APIs'], 'no debe compartir arreglos con el CV base');
    assert.deepEqual(mockTailorOutcome(base, { title: 'Dev Rust', company: 'Zeta' }).model, 'mock');
  });

  it('tailorCv envía el CV y la oferta al modelo y normaliza la propuesta contra el CV base', async () => {
    const client = fakeClient(() =>
      '```json\n' +
      JSON.stringify({
        summary: '  Resumen adaptado a Rust  ',
        experience: [{ role: 'Cargo inventado', company: 'Otra', period: '1999', bullets: ['APIs en Rust'] }],
        skills_order: ['rust', 'Kubernetes', 'SQL'],
        keywords_added: ['Kubernetes'],
        gaps: ['Kubernetes'],
        notes: 'Prioriza Rust.',
      }) +
      '\n```',
    );
    const out = await tailorCv(client, base, job({ title: 'Dev Rust', company: 'Zeta', description: 'Buscamos Rust y Kubernetes.' }));
    assert.equal(out.model, 'fake-model-2026');
    assert.equal(out.proposal.summary, 'Resumen adaptado a Rust');
    // La propuesta normalizada conserva lo que respondió el modelo…
    assert.equal(out.proposal.experience[0].role, 'Cargo inventado');
    assert.deepEqual(out.proposal.experience[0].bullets, ['APIs en Rust']);
    // …salvo la grafía de las habilidades, que adopta la del CV base («rust» → «Rust»).
    assert.deepEqual(out.proposal.skills_order, ['Rust', 'Kubernetes', 'SQL']);
    assert.deepEqual(out.proposal.keywords_added, ['Kubernetes']);
    assert.deepEqual(out.proposal.gaps, ['Kubernetes']);

    assert.equal(client.calls.length, 1);
    assert.deepEqual(client.calls[0].opts, { json: true, temperature: 0.2, maxTokens: 2500, timeoutMs: 120_000, signal: undefined });
    assert.match(client.calls[0].system, /SIN inventar experiencia/);
    assert.match(client.calls[0].user, /"full_name": "Ana Pérez"/);
    assert.match(client.calls[0].user, /Título: Dev Rust\nEmpresa: Zeta/);
  });

  it('parseProposal y tailoringPrompt funcionan con datos mínimos', () => {
    const p = parseProposal('{"notes":"solo notas"}', base);
    assert.equal(p.summary, base.summary);
    assert.deepEqual(p.experience[0].bullets, ['Hice APIs']);
    assert.equal(p.notes, 'solo notas');

    const { system, user } = tailoringPrompt(base, job({ description: '' }));
    assert.match(system, /"gaps"/);
    assert.match(user, /CV BASE \(JSON\):/);
    assert.match(user, /\(sin descripción\)/);
  });
});
