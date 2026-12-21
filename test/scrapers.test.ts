//! Scrapers de portales: mappers, filtros locales, topes, caché y manejo de errores HTTP.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { mapArbeitnowJob, arbeitnowPortal } from '../src/core/scrapers/arbeitnow.ts';
import { buildGetOnBoardDescription, getOnBoardPortal, mapGetOnBoardItem } from '../src/core/scrapers/getonboard.ts';
import { PortalHttpError, portalGetJson, portalGetText } from '../src/core/scrapers/http.ts';
import { PORTALS, portalIds, portalInfo, scrapeMock, sampleJobs } from '../src/core/scrapers/index.ts';
import { jobicyPortal, mapJobicyJob } from '../src/core/scrapers/jobicy.ts';
import { mapRemoteOkJob, remoteOkPortal } from '../src/core/scrapers/remoteok.ts';
import { clearRemotiveCache, mapRemotiveJob, remotivePortal } from '../src/core/scrapers/remotive.ts';
import type { ScrapeRequest } from '../src/core/scrapers/types.ts';
import { fakeFetch, jsonResponse, textResponse } from './helpers.ts';

function req(over: Partial<ScrapeRequest> & Pick<ScrapeRequest, 'fetchImpl'>): ScrapeRequest {
  return { keywords: ['rust'], maxPerKeyword: 5, ...over };
}

// ------------------------------------------------------------------ GetOnBoard

function gobItem(over: { id?: string; attrs?: Record<string, unknown>; links?: Record<string, unknown> } = {}) {
  return {
    id: over.id ?? '101',
    attributes: {
      title: 'Programador Backend Rust',
      company: { data: { attributes: { name: 'Andes Fintech' } } },
      countries: ['Chile'],
      remote_modality: 'remote_local',
      min_salary: 2000,
      max_salary: 4000,
      category_name: 'programación',
      perks: ['health_insurance', 'training_budget'],
      published_at: '2026-01-10T12:00:00Z',
      description_headline: 'Sobre el rol',
      description: '<p>Hola <b>mundo</b></p>',
      projects: '<p>Proyecto secreto</p>',
      functions_headline: 'Funciones',
      functions: '<ul><li>APIs</li><li>Pagos</li></ul>',
      benefits_headline: '',
      benefits: '<p>Seguro</p>',
      ...(over.attrs ?? {}),
    },
    links: { public_url: 'https://www.getonbrd.com/empleos/dev-rust', ...(over.links ?? {}) },
  };
}

describe('GetOnBoard', () => {
  it('mapea un aviso completo con empresa, sueldo, modalidad, etiquetas y descripción por secciones', () => {
    const job = mapGetOnBoardItem(gobItem());
    assert.ok(job);
    assert.equal(job.portal, 'getonboard');
    assert.equal(job.external_id, '101');
    assert.equal(job.url, 'https://www.getonbrd.com/empleos/dev-rust');
    assert.equal(job.title, 'Programador Backend Rust');
    assert.equal(job.company, 'Andes Fintech');
    assert.equal(job.location, 'Chile');
    assert.equal(job.modality_raw, 'Remoto (Chile)');
    assert.equal(job.salary_text, 'USD 2,000 – 4,000 (según aviso)');
    assert.deepEqual(job.tags, ['programación', 'health insurance', 'training budget']);
    assert.equal(job.published_at, '2026-01-10T12:00:00.000Z');
    assert.equal(
      job.description,
      'Sobre el rol\nHola mundo\n\nProyecto\nProyecto secreto\n\nFunciones\n• APIs\n• Pagos\n\nSeguro',
    );
  });

  it('tolera avisos incompletos y descarta los que no tienen id o título', () => {
    const minimal = mapGetOnBoardItem({ id: '7', attributes: { title: '  Desarrollador  ' } });
    assert.ok(minimal);
    assert.equal(minimal.title, 'Desarrollador');
    assert.equal(minimal.company, 'Empresa no informada');
    assert.equal(minimal.url, 'https://www.getonbrd.com/jobs/7');
    assert.equal(minimal.location, null);
    assert.equal(minimal.modality_raw, null);
    assert.equal(minimal.salary_text, null);
    assert.equal(minimal.description, '');
    assert.deepEqual(minimal.tags, []);
    assert.equal(minimal.published_at, null);

    assert.equal(mapGetOnBoardItem({ id: '7', attributes: {} }), null);
    assert.equal(mapGetOnBoardItem({ attributes: { title: 'Sin id' } }), null);
    assert.equal(mapGetOnBoardItem('texto'), null);
    assert.equal(mapGetOnBoardItem(null), null);
  });

  it('traduce las modalidades informadas y los distintos formatos de sueldo', () => {
    const mod = (attrs: Record<string, unknown>) => mapGetOnBoardItem({ id: '1', attributes: { title: 'Aviso', ...attrs } })?.modality_raw;
    assert.equal(mod({ remote_modality: 'remote_global' }), 'Remoto (global)');
    assert.equal(mod({ remote_modality: 'hybrid' }), 'Híbrido');
    assert.equal(mod({ remote_modality: 'onsite' }), 'Presencial');
    assert.equal(mod({ remote_modality: 'presential' }), 'Presencial');
    assert.equal(mod({ remote_modality: 'in_person' }), 'Presencial');
    assert.equal(mod({ remote_modality: '', remote: true }), 'Remoto');
    assert.equal(mod({ remote_modality: '', remote: false }), null);

    const sal = (attrs: Record<string, unknown>) => mapGetOnBoardItem({ id: '1', attributes: { title: 'Aviso', ...attrs } })?.salary_text;
    assert.equal(sal({ min_salary: 0, max_salary: 3000 }), 'USD 3,000 (según aviso)');
    assert.equal(sal({ min_salary: 2500, max_salary: 2500 }), 'USD 2,500 (según aviso)');
    assert.equal(sal({ min_salary: null, max_salary: null }), null);
    assert.equal(sal({ min_salary: 'abc', max_salary: 0 }), null);
  });

  it('buildGetOnBoardDescription omite secciones vacías', () => {
    assert.equal(buildGetOnBoardDescription({ description: '<p>Hola &amp; chao</p>' }), 'Hola & chao');
    assert.equal(buildGetOnBoardDescription({}), '');
    assert.equal(buildGetOnBoardDescription({ benefits_headline: 'Beneficios', benefits: '<li>Seguro</li>' }), 'Beneficios\n• Seguro');
  });

  it('scrape consulta la API con query, per_page y expand[]=company y cabeceras de navegador', async () => {
    const ff = fakeFetch(() => jsonResponse({ data: [gobItem({ id: '1' }), gobItem({ id: '2' })] }));
    const logs: string[] = [];
    const out = await getOnBoardPortal.scrape(req({ keywords: ['programador'], maxPerKeyword: 5, fetchImpl: ff.fetchImpl, log: (l) => logs.push(l) }));

    assert.equal(out.errors.length, 0);
    assert.equal(out.jobs.length, 2);
    assert.equal(ff.calls.length, 1);
    const url = new URL(ff.calls[0].url);
    assert.equal(url.origin + url.pathname, 'https://www.getonbrd.com/api/v0/search/jobs');
    assert.equal(url.searchParams.get('query'), 'programador');
    assert.equal(url.searchParams.get('per_page'), '5');
    assert.equal(url.searchParams.get('expand[]'), 'company');
    const headers = (ff.calls[0].init?.headers ?? {}) as Record<string, string>;
    assert.match(headers['User-Agent'] ?? '', /Mozilla\/5\.0/);
    assert.equal(ff.calls[0].init?.method, 'GET');
    assert.deepEqual(logs, ['[getonboard] «programador»: 2 avisos']);
  });

  it('limita per_page a 50, respeta el tope por palabra clave y no repite avisos entre palabras', async () => {
    let call = 0;
    const ff = fakeFetch(() => {
      call++;
      if (call === 1) return jsonResponse({ data: [gobItem({ id: '1' }), gobItem({ id: '2' })] });
      // Segunda palabra clave: el aviso 1 ya se vio; el 3 es nuevo.
      return jsonResponse({ data: [gobItem({ id: '1' }), gobItem({ id: '3' }), gobItem({ id: '4' })] });
    });
    const out = await getOnBoardPortal.scrape(req({ keywords: ['rust', 'backend'], maxPerKeyword: 1, fetchImpl: ff.fetchImpl }));
    assert.deepEqual(out.jobs.map((j) => j.external_id), ['1', '3']);
    assert.equal(out.errors.length, 0);

    const ff2 = fakeFetch(() => jsonResponse({ data: [] }));
    await getOnBoardPortal.scrape(req({ keywords: ['dev'], maxPerKeyword: 500, fetchImpl: ff2.fetchImpl }));
    assert.equal(new URL(ff2.calls[0].url).searchParams.get('per_page'), '50');
  });

  it('se detiene ante un 403/429 para no insistir con más palabras clave', async () => {
    const ff = fakeFetch(() => jsonResponse({ error: 'forbidden' }, 429));
    const out = await getOnBoardPortal.scrape(req({ keywords: ['rust', 'backend', 'go'], maxPerKeyword: 5, fetchImpl: ff.fetchImpl }));
    assert.equal(ff.calls.length, 1);
    assert.equal(out.jobs.length, 0);
    assert.equal(out.errors.length, 1);
    assert.match(out.errors[0], /^getonboard «rust»: HTTP 429/);
    assert.match(out.errors[0], /demasiadas solicitudes/);
  });

  it('un error 500 no detiene las demás palabras clave y una respuesta no JSON se informa como error', async () => {
    let call = 0;
    const ff = fakeFetch(() => {
      call++;
      if (call === 1) return jsonResponse({ error: 'boom' }, 500);
      return jsonResponse({ data: [gobItem({ id: '9' })] });
    });
    const out = await getOnBoardPortal.scrape(req({ keywords: ['rust', 'backend'], maxPerKeyword: 5, fetchImpl: ff.fetchImpl }));
    assert.equal(ff.calls.length, 2);
    assert.equal(out.jobs.length, 1);
    assert.equal(out.jobs[0].external_id, '9');
    assert.equal(out.errors.length, 1);
    assert.match(out.errors[0], /HTTP 500/);

    const html = fakeFetch(() => textResponse('<html>mantención</html>', 200));
    const out2 = await getOnBoardPortal.scrape(req({ keywords: ['rust'], fetchImpl: html.fetchImpl }));
    assert.equal(out2.jobs.length, 0);
    assert.match(out2.errors[0], /respuesta no JSON/);
  });
});

// ------------------------------------------------------------------ Remote OK

const legalNotice = { legal: 'Remote OK API. Attribution required.', terms: 'link back' };

function rokJob(over: Record<string, unknown> = {}) {
  return {
    id: 1001,
    position: 'Senior Rust Engineer',
    company: 'Acme Remote',
    location: 'Worldwide',
    url: 'https://remoteok.com/remote-jobs/1001-senior-rust-engineer',
    apply_url: 'https://remoteok.com/l/1001',
    description: '<p>Build <b>Rust</b> services</p>',
    tags: ['rust', 'backend'],
    salary_min: 80000,
    salary_max: 100000,
    date: '2026-02-01T10:00:00Z',
    ...over,
  };
}

describe('Remote OK', () => {
  it('descarta el aviso legal y mapea los campos del feed', () => {
    assert.equal(mapRemoteOkJob(legalNotice), null);
    assert.equal(mapRemoteOkJob({ id: 5, position: '' }), null);
    assert.equal(mapRemoteOkJob(null as unknown as Record<string, unknown>), null);

    const job = mapRemoteOkJob(rokJob());
    assert.ok(job);
    assert.equal(job.portal, 'remoteok');
    assert.equal(job.external_id, '1001');
    assert.equal(job.title, 'Senior Rust Engineer');
    assert.equal(job.company, 'Acme Remote');
    assert.equal(job.location, 'Worldwide');
    assert.equal(job.url, 'https://remoteok.com/l/1001');
    assert.equal(job.modality_raw, 'Remoto');
    assert.equal(job.salary_text, 'USD 80,000 – 100,000 anuales');
    assert.deepEqual(job.tags, ['rust', 'backend']);
    assert.equal(job.description, '<p>Build <b>Rust</b> services</p>');
    assert.equal(job.published_at, '2026-02-01T10:00:00.000Z');
  });

  it('usa url si no hay apply_url y calcula sueldos simples o ausentes', () => {
    const a = mapRemoteOkJob(rokJob({ apply_url: '', salary_max: 0 }));
    assert.ok(a);
    assert.equal(a.url, 'https://remoteok.com/remote-jobs/1001-senior-rust-engineer');
    assert.equal(a.salary_text, 'USD 80,000 anuales');

    const b = mapRemoteOkJob(rokJob({ id: '2002', salary_min: 0, salary_max: 0, location: '', company: '' }));
    assert.ok(b);
    assert.equal(b.external_id, '2002');
    assert.equal(b.salary_text, null);
    assert.equal(b.location, null);
    assert.equal(b.company, 'Empresa no informada');
  });

  it('scrape filtra en local, ignora el aviso legal y respeta el tope por palabra clave', async () => {
    const feed = [
      legalNotice,
      rokJob({ id: 1, position: 'Rust Developer', tags: ['rust'] }),
      rokJob({ id: 2, position: 'Python Developer', description: 'Django y Flask', tags: ['python'] }),
      rokJob({ id: 3, position: 'Backend Engineer', description: 'Trabajarás con Rust y Go', tags: ['backend'] }),
      rokJob({ id: 4, position: 'Rust Developer', tags: ['rust'] }),
    ];
    const ff = fakeFetch(() => jsonResponse(feed));
    const logs: string[] = [];
    const out = await remoteOkPortal.scrape(req({ keywords: ['rust'], maxPerKeyword: 2, fetchImpl: ff.fetchImpl, log: (l) => logs.push(l) }));
    assert.deepEqual(out.jobs.map((j) => j.external_id), ['1', '3']);
    assert.equal(out.errors.length, 0);
    assert.equal(ff.calls[0].url, 'https://remoteok.com/api');
    assert.deepEqual(logs, ['[remoteok] 2 avisos']);
  });

  it('una oferta que coincide con dos palabras clave cuenta para ambas', async () => {
    const feed = [
      legalNotice,
      rokJob({ id: 1, position: 'Rust Backend Engineer', tags: ['rust', 'backend'] }),
      rokJob({ id: 2, position: 'Rust Developer', tags: ['rust'] }),
      rokJob({ id: 3, position: 'Backend Developer', tags: ['backend'] }),
    ];
    const ff = fakeFetch(() => jsonResponse(feed));
    const out = await remoteOkPortal.scrape(req({ keywords: ['rust', 'backend'], maxPerKeyword: 1, fetchImpl: ff.fetchImpl }));
    assert.deepEqual(out.jobs.map((j) => j.external_id), ['1']);
  });

  it('scrape tolera respuestas que no son lista y errores HTTP', async () => {
    const obj = fakeFetch(() => jsonResponse({ hola: 'mundo' }));
    const a = await remoteOkPortal.scrape(req({ fetchImpl: obj.fetchImpl }));
    assert.deepEqual(a, { jobs: [], errors: [] });

    const down = fakeFetch(() => jsonResponse({ error: 'x' }, 503));
    const b = await remoteOkPortal.scrape(req({ fetchImpl: down.fetchImpl }));
    assert.equal(b.jobs.length, 0);
    assert.equal(b.errors.length, 1);
    assert.match(b.errors[0], /^remoteok: HTTP 503/);
  });
});

// ------------------------------------------------------------------ Arbeitnow

function arbeitnowJob(over: Record<string, unknown> = {}) {
  return {
    slug: 'senior-rust-engineer-berlin-123',
    company_name: 'Berlin Tech GmbH',
    title: 'Senior Rust Engineer',
    description: '<p>Remote friendly</p>',
    remote: true,
    url: 'https://www.arbeitnow.com/jobs/companies/berlin-tech/senior-rust-engineer-123',
    tags: ['rust', 'backend'],
    job_types: ['full-time'],
    location: 'Berlin, Germany',
    created_at: 1767225600, // 2026-01-01T00:00:00.000Z
    ...over,
  };
}

describe('Arbeitnow', () => {
  it('mapea el aviso (incluye job_types en etiquetas y fechas epoch)', () => {
    const job = mapArbeitnowJob(arbeitnowJob());
    assert.ok(job);
    assert.equal(job.portal, 'arbeitnow');
    assert.equal(job.external_id, 'senior-rust-engineer-berlin-123');
    assert.equal(job.title, 'Senior Rust Engineer');
    assert.equal(job.company, 'Berlin Tech GmbH');
    assert.equal(job.location, 'Berlin, Germany');
    assert.equal(job.modality_raw, 'Remoto');
    assert.equal(job.salary_text, null);
    assert.deepEqual(job.tags, ['rust', 'backend', 'full-time']);
    assert.equal(job.published_at, '2026-01-01T00:00:00.000Z');
    assert.equal(job.url, 'https://www.arbeitnow.com/jobs/companies/berlin-tech/senior-rust-engineer-123');
  });

  it('tolera campos ausentes y valida título y URL/slug', () => {
    const min = mapArbeitnowJob({ slug: 'solo-slug', title: 'Dev' });
    assert.ok(min);
    assert.equal(min.url, 'https://www.arbeitnow.com/jobs/solo-slug');
    assert.equal(min.external_id, 'solo-slug');
    assert.equal(min.company, 'Empresa no informada');
    assert.equal(min.location, null);
    assert.equal(min.modality_raw, null);
    assert.equal(min.published_at, null);
    assert.deepEqual(min.tags, []);

    assert.equal(mapArbeitnowJob({ slug: 's', title: '' }), null);
    assert.equal(mapArbeitnowJob({ title: 'Sin url ni slug' }), null);
    assert.equal(mapArbeitnowJob(null as unknown as Record<string, unknown>), null);
  });

  it('scrape filtra en local por palabras clave y respeta el tope', async () => {
    const data = {
      data: [
        arbeitnowJob({ slug: 'a', title: 'Senior Rust Engineer' }),
        arbeitnowJob({ slug: 'b', title: 'Python Developer', tags: ['python'], description: '<p>Flask</p>' }),
        arbeitnowJob({ slug: 'c', title: 'Backend Developer', description: '<p>Usamos Rust y PostgreSQL</p>', tags: [] }),
      ],
    };
    const ff = fakeFetch(() => jsonResponse(data));
    const top = await arbeitnowPortal.scrape(req({ keywords: ['rust'], maxPerKeyword: 1, fetchImpl: ff.fetchImpl }));
    assert.equal(ff.calls[0].url, 'https://www.arbeitnow.com/api/job-board-api');
    assert.deepEqual(top.jobs.map((j) => j.external_id), ['a']);
    assert.deepEqual(top.errors, []);

    const ff2 = fakeFetch(() => jsonResponse(data));
    const all = await arbeitnowPortal.scrape(req({ keywords: ['rust'], maxPerKeyword: 5, fetchImpl: ff2.fetchImpl }));
    assert.deepEqual(all.jobs.map((j) => j.external_id), ['a', 'c']);
  });

  it('scrape devuelve error legible si la API falla', async () => {
    const ff = fakeFetch(() => jsonResponse({}, 500));
    const out = await arbeitnowPortal.scrape(req({ fetchImpl: ff.fetchImpl }));
    assert.equal(out.jobs.length, 0);
    assert.match(out.errors[0], /^arbeitnow: HTTP 500/);
  });
});

// ------------------------------------------------------------------ Remotive

function remotiveJob(over: Record<string, unknown> = {}) {
  return {
    id: 501,
    url: 'https://remotive.com/remote-jobs/software-dev/senior-rust-engineer-501',
    title: 'Senior Rust Engineer',
    company_name: 'Remotive Labs',
    category: 'Software Development',
    tags: ['rust', 'software-development'],
    job_type: 'full_time',
    publication_date: '2026-02-10T08:30:00',
    candidate_required_location: 'Worldwide',
    salary: '$90,000 - $120,000',
    description: '<p>We build with <b>Rust</b></p>',
    ...over,
  };
}

describe('Remotive', () => {
  beforeEach(() => clearRemotiveCache());

  it('mapea el aviso, antepone la categoría a las etiquetas y las deduplica', () => {
    const job = mapRemotiveJob(remotiveJob());
    assert.ok(job);
    assert.equal(job.portal, 'remotive');
    assert.equal(job.external_id, '501');
    assert.equal(job.title, 'Senior Rust Engineer');
    assert.equal(job.company, 'Remotive Labs');
    assert.equal(job.location, 'Worldwide');
    assert.equal(job.modality_raw, 'Remoto');
    assert.equal(job.salary_text, '$90,000 - $120,000');
    assert.deepEqual(job.tags, ['Software Development', 'rust', 'software-development']);
    assert.equal(job.published_at, '2026-02-10T08:30:00.000Z');

    assert.equal(mapRemotiveJob(remotiveJob({ id: null })), null);
    assert.equal(mapRemotiveJob(remotiveJob({ url: '' })), null);
    assert.equal(mapRemotiveJob(remotiveJob({ title: '   ' })), null);
    const min = mapRemotiveJob({ id: 0, title: 'Dev', url: 'https://remotive.com/remote-jobs/x' });
    assert.ok(min);
    assert.equal(min.external_id, '0');
    assert.equal(min.company, 'Empresa no informada');
    assert.equal(min.salary_text, null);
    assert.equal(min.location, null);
  });

  it('scrape hace UNA llamada (primera palabra clave, limit calculado), filtra en local y cachea', async () => {
    const jobs = [
      remotiveJob({ id: 1, title: 'Rust Engineer', tags: ['rust'] }),
      remotiveJob({ id: 2, title: 'Python Developer', tags: ['python'], description: '<p>Django</p>' }),
      remotiveJob({ id: 3, title: 'Backend Developer', tags: [], description: '<p>Rust y Python</p>' }),
      remotiveJob({ id: 4, title: 'Rust Engineer II', tags: ['rust'] }),
    ];
    const ff = fakeFetch(() => jsonResponse({ jobs }));
    const logs: string[] = [];
    const out = await remotivePortal.scrape(
      req({ keywords: ['rust', 'python'], maxPerKeyword: 2, fetchImpl: ff.fetchImpl, log: (l) => logs.push(l) }),
    );
    // limit = max(20, 2 * 3) = 20; una sola llamada con la primera palabra clave.
    assert.equal(ff.calls.length, 1);
    const url = new URL(ff.calls[0].url);
    assert.equal(url.origin + url.pathname, 'https://remotive.com/api/remote-jobs');
    assert.equal(url.searchParams.get('search'), 'rust');
    assert.equal(url.searchParams.get('limit'), '20');

    // id 3 coincide con rust y python (cuenta para ambas); id 4 es el segundo de rust y queda fuera del tope.
    assert.deepEqual(out.jobs.map((j) => j.external_id), ['1', '2', '3']);
    assert.deepEqual(out.errors, []);
    assert.ok(logs.some((l) => /1 llamada \(búsqueda «rust»\), 1 palabra\(s\) clave filtradas en local/.test(l)));
    assert.equal(logs[logs.length - 1], '[remotive] 3 avisos');

    // Segunda pasada idéntica: sale de la caché en memoria, sin red.
    const other = fakeFetch(() => jsonResponse({ error: 'no debería llamarse' }, 500));
    const cached = await remotivePortal.scrape(req({ keywords: ['rust', 'python'], maxPerKeyword: 2, fetchImpl: other.fetchImpl }));
    assert.equal(other.calls.length, 0);
    assert.deepEqual(cached.jobs.map((j) => j.external_id), ['1', '2', '3']);
  });

  it('calcula el límite entre 20 y 100 y no llama a la red sin palabras clave', async () => {
    const ff = fakeFetch(() => jsonResponse({ jobs: [] }));
    await remotivePortal.scrape(req({ keywords: ['go'], maxPerKeyword: 50, fetchImpl: ff.fetchImpl }));
    assert.equal(new URL(ff.calls[0].url).searchParams.get('limit'), '100');

    clearRemotiveCache();
    const ff2 = fakeFetch(() => jsonResponse({ jobs: [] }));
    await remotivePortal.scrape(req({ keywords: ['go'], maxPerKeyword: 3, fetchImpl: ff2.fetchImpl }));
    assert.equal(new URL(ff2.calls[0].url).searchParams.get('limit'), '20');

    const ff3 = fakeFetch(() => jsonResponse({ jobs: [] }));
    const empty = await remotivePortal.scrape(req({ keywords: [], fetchImpl: ff3.fetchImpl }));
    assert.deepEqual(empty, { jobs: [], errors: [] });
    assert.equal(ff3.calls.length, 0);
  });

  it('scrape informa errores HTTP y descarta entradas inválidas de la respuesta', async () => {
    const down = fakeFetch(() => jsonResponse({}, 429));
    const err = await remotivePortal.scrape(req({ fetchImpl: down.fetchImpl }));
    assert.equal(err.jobs.length, 0);
    assert.match(err.errors[0], /^remotive: HTTP 429/);

    clearRemotiveCache();
    const ff = fakeFetch(() => jsonResponse({ jobs: [remotiveJob({ id: null }), remotiveJob({ id: 9, title: 'Rust Dev', tags: ['rust'] }), null] }));
    const out = await remotivePortal.scrape(req({ fetchImpl: ff.fetchImpl }));
    assert.deepEqual(out.jobs.map((j) => j.external_id), ['9']);
  });
});

// ------------------------------------------------------------------ Jobicy

function jobicyJob(over: Record<string, unknown> = {}) {
  return {
    id: 777,
    url: 'https://jobicy.com/jobs/777-senior-rust-engineer',
    jobTitle: 'Senior Rust Engineer',
    companyName: 'Jobicy Corp',
    jobGeo: 'Anywhere',
    jobIndustry: ['Software Engineering', 'IT'],
    jobType: ['full-time'],
    jobLevel: 'Senior',
    jobExcerpt: '<p>Buscamos <b>Rust</b> engineer</p>',
    jobDescription: '<p>Descripción completa con Rust</p>',
    pubDate: '2026-03-05T14:00:00',
    annualSalaryMin: 95000,
    annualSalaryMax: 125000,
    salaryCurrency: 'USD',
    ...over,
  };
}

describe('Jobicy', () => {
  it('mapea el aviso con etiquetas deduplicadas y sueldo anual', () => {
    const job = mapJobicyJob(jobicyJob());
    assert.ok(job);
    assert.equal(job.portal, 'jobicy');
    assert.equal(job.external_id, '777');
    assert.equal(job.title, 'Senior Rust Engineer');
    assert.equal(job.company, 'Jobicy Corp');
    assert.equal(job.location, 'Anywhere');
    assert.equal(job.modality_raw, 'Remoto');
    assert.equal(job.salary_text, 'USD 95,000 – 125,000 anuales');
    assert.deepEqual(job.tags, ['Software Engineering', 'IT', 'full-time', 'Senior']);
    assert.equal(job.description, '<p>Descripción completa con Rust</p>');
    assert.equal(job.published_at, '2026-03-05T14:00:00.000Z');
  });

  it('usa jobExcerpt si no hay jobDescription, admite industria como texto y tolera sueldo ausente', () => {
    const a = mapJobicyJob(jobicyJob({ jobDescription: '', jobIndustry: 'Data', annualSalaryMax: 0, salaryCurrency: '' }));
    assert.ok(a);
    assert.equal(a.description, '<p>Buscamos <b>Rust</b> engineer</p>');
    assert.deepEqual(a.tags, ['Data', 'full-time', 'Senior']);
    assert.equal(a.salary_text, 'USD 95,000 anuales');

    const b = mapJobicyJob(jobicyJob({ annualSalaryMin: null, annualSalaryMax: null }));
    assert.equal(b?.salary_text, null);

    assert.equal(mapJobicyJob(jobicyJob({ id: null })), null);
    assert.equal(mapJobicyJob(jobicyJob({ url: '' })), null);
    assert.equal(mapJobicyJob(jobicyJob({ jobTitle: '' })), null);
  });

  it('scrape filtra en local y respeta el tope por palabra clave', async () => {
    const data = {
      jobs: [
        jobicyJob({ id: 1, jobTitle: 'Rust Engineer' }),
        jobicyJob({ id: 2, jobTitle: 'Python Developer', jobExcerpt: '<p>Django</p>', jobDescription: '<p>Django</p>', jobIndustry: ['Data'] }),
        jobicyJob({ id: 3, jobTitle: 'Platform Engineer', jobExcerpt: '<p>Kubernetes y Rust</p>', jobDescription: '' }),
      ],
    };
    const ff = fakeFetch(() => jsonResponse(data));
    const top = await jobicyPortal.scrape(req({ keywords: ['rust'], maxPerKeyword: 1, fetchImpl: ff.fetchImpl }));
    assert.equal(ff.calls[0].url, 'https://jobicy.com/api/v2/remote-jobs?count=50');
    assert.deepEqual(top.jobs.map((j) => j.external_id), ['1']);
    assert.deepEqual(top.errors, []);

    const ff2 = fakeFetch(() => jsonResponse(data));
    const all = await jobicyPortal.scrape(req({ keywords: ['rust'], maxPerKeyword: 5, fetchImpl: ff2.fetchImpl }));
    assert.deepEqual(all.jobs.map((j) => j.external_id), ['1', '3']);
  });

  it('scrape informa errores de red como aviso no fatal', async () => {
    const ff = fakeFetch(() => {
      throw new Error('ECONNRESET');
    });
    const out = await jobicyPortal.scrape(req({ fetchImpl: ff.fetchImpl }));
    assert.equal(out.jobs.length, 0);
    assert.match(out.errors[0], /^jobicy: sin conexión \(ECONNRESET\)/);
  });
});

// ------------------------------------------------------------------ HTTP común

describe('utilidades HTTP de portales', () => {
  it('portalGetJson lanza PortalHttpError(200) si la respuesta no es JSON', async () => {
    const ff = fakeFetch(() => textResponse('<html>no soy json</html>', 200));
    await assert.rejects(
      () => portalGetJson('https://portal.example/api', { fetchImpl: ff.fetchImpl }),
      (e: unknown) => {
        assert.ok(e instanceof PortalHttpError);
        assert.equal(e.status, 200);
        assert.match(e.message, /^respuesta no JSON: /);
        return true;
      },
    );
  });

  it('portalGetText describe los estados más comunes y los fallos de red', async () => {
    const cases: [number, RegExp][] = [
      [403, /HTTP 403 \(acceso rechazado/],
      [404, /HTTP 404 \(endpoint no encontrado\)/],
      [429, /HTTP 429 \(demasiadas solicitudes/],
      [502, /HTTP 502 \(error del servidor del portal\)/],
      [418, /^HTTP 418$/],
    ];
    for (const [status, re] of cases) {
      const ff = fakeFetch(() => textResponse('', status));
      await assert.rejects(
        () => portalGetText('https://portal.example/api', { fetchImpl: ff.fetchImpl }),
        (e: unknown) => {
          assert.ok(e instanceof PortalHttpError);
          assert.equal(e.status, status);
          assert.match(e.message, re);
          return true;
        },
      );
    }
    const down = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    await assert.rejects(
      () => portalGetText('https://portal.example/api', { fetchImpl: down.fetchImpl }),
      (e: unknown) => {
        assert.ok(e instanceof PortalHttpError);
        assert.equal(e.status, 0);
        assert.match(e.message, /^sin conexión \(fetch failed\)/);
        return true;
      },
    );
  });

  it('respeta una señal ya abortada', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const ff = fakeFetch(() => jsonResponse({}));
    await assert.rejects(
      () => portalGetJson('https://portal.example/api', { fetchImpl: ff.fetchImpl, signal: ctrl.signal }),
      (e: unknown) => e instanceof PortalHttpError && e.status === 0 && /sin conexión \(Operación cancelada\)/.test(e.message),
    );
  });
});

// ------------------------------------------------------------------ Mock y catálogo

describe('avisos de ejemplo (mock)', () => {
  it('genera 8 avisos con fechas relativas a nowMs', () => {
    const now = Date.UTC(2026, 5, 15, 12, 0, 0);
    const jobs = sampleJobs(now);
    assert.equal(jobs.length, 8);
    assert.equal(jobs[0].external_id, 'mock-1');
    assert.equal(jobs[0].url, 'https://example.invalid/empleos/mock-1');
    assert.equal(jobs[7].published_at, new Date(now - 6 * 86_400_000).toISOString());
    assert.ok(jobs.every((j) => j.portal === 'mock'));
  });

  it('scrapeMock filtra por palabras clave con el mismo emparejamiento que los portales', async () => {
    const logs: string[] = [];
    const out = await scrapeMock({ keywords: ['programador'], maxPerKeyword: 12, log: (l) => logs.push(l) });
    assert.deepEqual(out.jobs.map((j) => j.external_id), ['mock-2', 'mock-3', 'mock-6']);
    assert.deepEqual(out.errors, []);
    assert.deepEqual(logs, ['[mock-scrape] 3 avisos de ejemplo']);

    const rust = await scrapeMock({ keywords: ['rust'], maxPerKeyword: 12 });
    assert.deepEqual(rust.jobs.map((j) => j.external_id), ['mock-1']);

    const capped = await scrapeMock({ keywords: ['programador'], maxPerKeyword: 1 });
    assert.deepEqual(capped.jobs.map((j) => j.external_id), ['mock-2']);

    // Los objetos devueltos son copias: mutarlos no altera las plantillas.
    rust.jobs[0].title = 'cambiado';
    assert.equal((await scrapeMock({ keywords: ['rust'], maxPerKeyword: 12 })).jobs[0].title, 'Desarrollador Backend Rust (100% remoto)');
  });

  it('scrapeMock sin coincidencias devuelve una lista vacía', async () => {
    const out = await scrapeMock({ keywords: ['astronauta'], maxPerKeyword: 12 });
    assert.deepEqual(out, { jobs: [], errors: [] });
  });
});

describe('catálogo de portales', () => {
  it('expone los portales chilenos y los internacionales', () => {
    assert.deepEqual(portalIds(), [
      'computrabajo',
      'chiletrabajos',
      'trabajando',
      'laborum',
      'bumeran',
      'indeed',
      'bne',
      'empleospublicos',
      'linkedin',
      'getonboard',
      'remoteok',
      'arbeitnow',
      'remotive',
      'jobicy',
    ]);
    const browser = new Set(['laborum', 'bumeran', 'indeed']);
    for (const p of PORTALS) {
      assert.equal(p.needs_browser, browser.has(p.id), p.id);
      assert.match(p.homepage, /^https:\/\//);
      assert.equal(portalInfo(p.id), p);
    }
    for (const id of ['getonboard', 'remoteok', 'arbeitnow', 'remotive', 'jobicy']) {
      const p = portalInfo(id)!;
      assert.equal(p.group, 2);
      assert.ok(p.terms && p.terms.length > 10, `${id} debe declarar condiciones de uso`);
    }
    assert.equal(portalInfo('noexiste'), undefined);
  });
});
