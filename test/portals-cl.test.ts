//! Portales chilenos: parsers sobre fixtures reducidos (de research/html, sin scripts ni
//! sesiones), fechas relativas, registro de fallos de detalle y el worker Playwright.

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { mapBneItem, bnePortal } from '../src/core/scrapers/bne.ts';
import { laborumPortal, parseWorkerOutput, pythonCandidates, runWorker } from '../src/core/scrapers/browser.ts';
import { chiletrabajosPortal, parseChiletrabajosDetail, parseChiletrabajosSearch } from '../src/core/scrapers/chiletrabajos.ts';
import { applyComputrabajoDetail, parseComputrabajoSearch } from '../src/core/scrapers/computrabajo.ts';
import {
  empleosPublicosPortal,
  formatRenta,
  mapEmpleosPublicosItem,
  parseEmpleosPublicosDetail,
} from '../src/core/scrapers/empleospublicos.ts';
import { parseLinkedInDetail, parseLinkedInSearch } from '../src/core/scrapers/linkedin.ts';
import { spanishDateToIso, textHasKeyword } from '../src/core/scrapers/parse.ts';
import { applyTrabajandoDetail, parseTrabajandoSearch, trabajandoPortal } from '../src/core/scrapers/trabajando.ts';
import { fakeFetch, jsonResponse, tempDir, textResponse } from './helpers.ts';

const fx = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', 'scrapers', name), 'utf8');
const NOW = new Date(2026, 11, 20, 12, 0, 0);

describe('fechas en español', () => {
  it('normaliza fechas relativas y absolutas a YYYY-MM-DD', () => {
    assert.equal(spanishDateToIso('Hace 2 días', NOW), '2026-12-18');
    assert.equal(spanishDateToIso('Publicado hace más de 30 días', NOW), '2026-11-20');
    assert.equal(spanishDateToIso('hace 3 horas', NOW), '2026-12-20');
    assert.equal(spanishDateToIso('Hace 1 semana', NOW), '2026-12-13');
    assert.equal(spanishDateToIso('Ayer', NOW), '2026-12-19');
    assert.equal(spanishDateToIso('Hoy', NOW), '2026-12-20');
    assert.equal(spanishDateToIso('17 de diciembre de 2026', NOW), '2026-12-17');
    assert.equal(spanishDateToIso('14/12/2026', NOW), '2026-12-14');
    assert.equal(spanishDateToIso('2026-12-17 16:52', NOW), '2026-12-17');
    assert.equal(spanishDateToIso('sin fecha', NOW), null);
  });

  it('textHasKeyword exige cada palabra de la búsqueda', () => {
    assert.ok(textHasKeyword('Analista Programador Senior', 'analista programador'));
    assert.ok(textHasKeyword('Programadora .NET', 'programador'));
    assert.ok(!textHasKeyword('Analista contable', 'analista programador'));
  });
});

describe('Computrabajo', () => {
  it('lee tarjetas y el detalle', () => {
    const jobs = parseComputrabajoSearch(fx('computrabajo_search.html'), NOW);
    assert.equal(jobs.length, 3);
    const j = jobs[0];
    assert.equal(j.external_id, 'BE0FA6D657DFB71F61373E686DCF3405');
    assert.equal(j.title, 'Analista programador');
    assert.equal(j.company, 'MM ASESORIAS');
    assert.equal(j.location, 'Santiago Centro, R.Metropolitana');
    assert.match(j.url, /^https:\/\/cl\.computrabajo\.com\/ofertas-de-trabajo\/.+BE0FA6D657DFB71F61373E686DCF3405$/);
    assert.match(j.published_at ?? '', /^\d{4}-\d{2}-\d{2}$/);
    applyComputrabajoDetail(j, fx('computrabajo_detail.html'));
    assert.ok((j.description ?? '').length > 300);
    assert.match(j.salary_text ?? '', /1\.800\.000/);
    assert.throws(() => applyComputrabajoDetail({ ...j }, '<html></html>'));
  });
});

describe('Chiletrabajos', () => {
  it('lee tarjetas y el detalle', () => {
    const jobs = parseChiletrabajosSearch(fx('chiletrabajos_search.html'), NOW);
    assert.equal(jobs.length, 3);
    assert.deepEqual(
      { ...jobs[0] },
      {
        portal: 'chiletrabajos',
        external_id: '3908256',
        url: 'https://www.chiletrabajos.cl/trabajo/analista-programador-3908256',
        title: 'Analista Programador',
        company: 'Coldwell banker chile',
        location: 'Santiago',
        modality_raw: null,
        salary_text: null,
        description: '',
        published_at: '2026-12-17',
      },
    );
    const d = parseChiletrabajosDetail(fx('chiletrabajos_detail.html'));
    assert.ok(d.includes('Analistas Programadores') && d.includes('Node.js') && d.length > 800);
  });

  it('registra los fallos de detalle sin descartar el aviso', async () => {
    const search = fx('chiletrabajos_search.html');
    const ff = fakeFetch((url) => (url.includes('encuentra-un-empleo') ? textResponse(search) : textResponse('', 500)));
    const logs: string[] = [];
    const out = await chiletrabajosPortal.scrape({
      keywords: ['analista programador'],
      maxPerKeyword: 2,
      fetchImpl: ff.fetchImpl,
      log: (l) => logs.push(l),
    });
    assert.equal(out.jobs.length, 2);
    assert.equal(out.errors.length, 1);
    assert.match(out.errors[0], /chiletrabajos «analista programador»: 2 de 2 detalles fallaron/);
    assert.equal(logs.filter((l) => l.startsWith('[chiletrabajos] detalle falló https://')).length, 2);
  });
});

describe('Trabajando', () => {
  it('lee la API de búsqueda y aplica el detalle', () => {
    const jobs = parseTrabajandoSearch(fx('trabajando_search.json'), 'programador');
    assert.equal(jobs.length, 2);
    const j = jobs[0];
    assert.equal(j.external_id, '6162927');
    assert.equal(j.title, 'TENS - ONCOLOGÍA PROGRAMA DE VERANO');
    assert.equal(j.company, 'Empresa no informada');
    assert.equal(j.location, 'Providencia, Metropolitana de Santiago');
    assert.equal(j.published_at, '2026-12-17');
    assert.equal(jobs[1].company, 'PYA');
    applyTrabajandoDetail(j, fx('trabajando_detail.json'));
    assert.equal(j.url, 'https://www.trabajando.cl/trabajo-programador/trabajo/6162927-tens-oncologia-programa-de-verano');
    assert.equal(j.salary_text, null); // mostrarSueldo: false
    assert.ok((j.description ?? '').length > 200);
  });

  it('formatea el sueldo cuando el aviso lo muestra', () => {
    const j = parseTrabajandoSearch(fx('trabajando_search.json'), 'programador')[0];
    applyTrabajandoDetail(j, JSON.stringify({ mostrarSueldo: true, sueldo: 1250000, nombreMoneda: 'Pesos Chilenos' }));
    assert.equal(j.salary_text, '$1.250.000 (Pesos Chilenos)');
  });

  it('scrape consulta búsqueda + detalle por aviso', async () => {
    const ff = fakeFetch((url) =>
      url.includes('/api/searchjob') ? textResponse(fx('trabajando_search.json')) : textResponse(fx('trabajando_detail.json')),
    );
    const out = await trabajandoPortal.scrape({ keywords: ['programador'], maxPerKeyword: 1, fetchImpl: ff.fetchImpl });
    assert.equal(out.jobs.length, 1);
    assert.deepEqual(out.errors, []);
    assert.deepEqual(
      ff.calls.map((c) => c.url),
      [
        'https://www.trabajando.cl/api/searchjob?palabraClave=programador&pagina=1&orden=RANKING&tipoOrden=DESC',
        'https://www.trabajando.cl/api/ofertas/6162927',
      ],
    );
  });
});

describe('BNE', () => {
  it('mapea avisos con jornada, modalidad y sueldo visible', () => {
    const data = JSON.parse(fx('bne_search.json'));
    const [a, b] = data.content.map(mapBneItem);
    assert.equal(a.external_id, '1609694:2026-177484');
    assert.equal(a.title, 'Analista Programador');
    assert.equal(a.company, 'FORUM SERVICIOS FINANCIEROS S.A.');
    assert.equal(a.location, 'Las Condes, Metropolitana');
    assert.equal(a.modality_raw, 'Híbrido');
    assert.equal(a.published_at, '2026-12-17');
    assert.match(a.description, /Jornada: Jornada Completa \| Modalidad: Híbrido$/);
    assert.equal(a.salary_text, null);
    assert.equal(b.salary_text, '$2.260.001 o más');
  });

  it('busca con POST JSON y pagina hasta totalPages', async () => {
    const data = JSON.parse(fx('bne_search.json'));
    const ff = fakeFetch((url) => jsonResponse(url.includes('page=0') ? data : { content: [], totalPages: 2 }));
    const out = await bnePortal.scrape({ keywords: ['programador'], maxPerKeyword: 5, fetchImpl: ff.fetchImpl });
    assert.equal(out.jobs.length, 2);
    assert.equal(ff.calls[0].init?.method, 'POST');
    assert.deepEqual(ff.calls[0].body, { textoBusqueda: 'programador' });
    assert.equal(ff.calls.length, 2);
  });
});

describe('Empleos Públicos', () => {
  it('mapea convocatorias y la renta', () => {
    const data = JSON.parse(fx('empleospublicos_api.json'));
    const j = mapEmpleosPublicosItem(data.data[0], 0)!;
    assert.equal(j.external_id, '145602');
    assert.match(j.title, /^CARGO ANALISTA/);
    assert.match(j.location ?? '', /Valparaíso/);
    assert.equal(j.published_at, '2026-12-14');
    assert.equal(formatRenta('2037452,00'), '$2.037.452');
    assert.equal(formatRenta('0,00'), null);
  });

  it('el detalle conserva descripción, perfil y requisitos y omite las preguntas', () => {
    const d = parseEmpleosPublicosDetail(fx('empleospublicos_detail.html'));
    for (const s of ['Descripción del Cargo', 'Funciones del Cargo', 'Perfil de la Función', 'Requisitos Generales']) {
      assert.ok(d.includes(s), s);
    }
    assert.ok(!d.includes('Preguntas Postulante'));
    assert.throws(() => parseEmpleosPublicosDetail('<html></html>'));
  });

  it('filtra en cliente por cargo y descarga el listado una sola vez', async () => {
    const api = JSON.parse(fx('empleospublicos_api.json'));
    const ff = fakeFetch((url) =>
      url.includes('apiConvocatorias') ? jsonResponse({ ...api, total: api.data.length }) : textResponse(fx('empleospublicos_detail.html')),
    );
    const out = await empleosPublicosPortal.scrape({ keywords: ['analista', 'astronauta'], maxPerKeyword: 1, fetchImpl: ff.fetchImpl });
    assert.equal(out.jobs.length, 1);
    assert.match(out.jobs[0].description ?? '', /Descripción del Cargo[\s\S]*Tipo de vacante/);
    assert.equal(ff.calls.filter((c) => c.url.includes('apiConvocatorias')).length, 1);
  });
});

describe('LinkedIn', () => {
  it('lee tarjetas de la guest API y el detalle', () => {
    const jobs = parseLinkedInSearch(fx('linkedin_search.html'));
    assert.equal(jobs.length, 3);
    const j = jobs[0];
    assert.equal(j.external_id, '4491710452');
    assert.equal(j.title, 'Desarrollador Django Senior - Trabajo Remoto | REF#296994');
    assert.equal(j.company, 'BairesDev');
    assert.equal(j.published_at, '2026-12-09');
    assert.ok(j.url.startsWith('https://cl.linkedin.com/jobs/view/') && !j.url.includes('?'));
    const d = parseLinkedInDetail(fx('linkedin_detail.html'));
    assert.ok(d.includes('BairesDev') && d.includes('Django'));
  });
});

describe('worker Playwright (Laborum/Bumeran/Indeed)', () => {
  it('en Windows prefiere el lanzador py -3 antes que python del PATH; CLJR_PYTHON manda', () => {
    assert.deepEqual(pythonCandidates({}, 'win32'), [['py', ['-3']], ['python', []]]);
    assert.deepEqual(pythonCandidates({}, 'linux'), [['python3', []]]);
    assert.deepEqual(pythonCandidates({ CLJR_PYTHON: 'C:/py/python.exe' }, 'win32'), [['C:/py/python.exe', []]]);
  });

  it('si el intérprete no existe, el error lo dice y sugiere CLJR_PYTHON', async () => {
    const prev = process.env.CLJR_PYTHON;
    process.env.CLJR_PYTHON = 'no-existe-python-xyz';
    try {
      await assert.rejects(runWorker('laborum', 'x', 3), /no se pudo iniciar Python \(no-existe-python-xyz\).*CLJR_PYTHON/);
    } finally {
      if (prev === undefined) delete process.env.CLJR_PYTHON;
      else process.env.CLJR_PYTHON = prev;
    }
  });

  it('convierte la línea JSON del worker', () => {
    const line = JSON.stringify({
      portal: 'laborum',
      jobs: [
        {
          source: 'laborum',
          external_id: '1',
          url: 'https://www.laborum.cl/empleos/1',
          title: 'Analista Programador',
          company: 'Confidencial',
          location: 'Santiago',
          portal_modality: 'Remoto',
          salary_raw: '$1.500.000',
          description: ' Desc ',
          published_at: 'Hace 2 días',
        },
        { external_id: '', url: '', title: '' },
      ],
      error: null,
    });
    const res = parseWorkerOutput('laborum', `log previo\n${line}\n`);
    assert.equal(res.error, null);
    assert.equal(res.jobs.length, 1);
    const j = res.jobs[0];
    assert.equal(j.company, 'Empresa no informada');
    assert.equal(j.modality_raw, 'Remoto');
    assert.equal(j.salary_text, '$1.500.000');
    assert.equal(j.description, 'Desc');
    assert.match(j.published_at ?? '', /^\d{4}-\d{2}-\d{2}$/);
    assert.throws(() => parseWorkerOutput('laborum', 'sin json'));
  });

  it('mata el worker al superar el tiempo límite y reporta el error del portal', async () => {
    const tmp = tempDir();
    const prevPy = process.env.CLJR_PYTHON;
    const prevScript = process.env.CLJR_WORKER_SCRIPT;
    try {
      // Node hace de "python": el script recibe los mismos argumentos que pw_worker.py.
      process.env.CLJR_PYTHON = process.execPath;
      const slow = tmp.file('slow.js');
      writeFileSync(slow, 'setTimeout(() => {}, 60000);');
      process.env.CLJR_WORKER_SCRIPT = slow;
      const started = Date.now();
      await assert.rejects(runWorker('laborum', 'x', 3, { timeoutMs: 300 }), /superó/);
      assert.ok(Date.now() - started < 5000);

      const blocked = tmp.file('blocked.js');
      writeFileSync(blocked, 'console.error("abriendo navegador"); console.log(JSON.stringify({portal:"laborum",jobs:[],error:"bloqueado (403)"}));');
      process.env.CLJR_WORKER_SCRIPT = blocked;
      const logs: string[] = [];
      const out = await laborumPortal.scrape({ keywords: ['programador'], maxPerKeyword: 3, log: (l) => logs.push(l) });
      assert.deepEqual(out.jobs, []);
      assert.deepEqual(out.errors, ['laborum «programador»: bloqueado (403)']);
      assert.ok(logs.includes('[laborum/worker] abriendo navegador'));
    } finally {
      if (prevPy === undefined) delete process.env.CLJR_PYTHON;
      else process.env.CLJR_PYTHON = prevPy;
      if (prevScript === undefined) delete process.env.CLJR_WORKER_SCRIPT;
      else process.env.CLJR_WORKER_SCRIPT = prevScript;
      tmp.cleanup();
    }
  });
});
