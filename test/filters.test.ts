//! Filtros, sueldo, filtros de búsqueda normalizados y resumen del barrido.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  checkJobFilters,
  detectMonthlyClp,
  formatClp,
  jobFingerprint,
  jobHash,
  jobMatchesModality,
  normalizeRawJob,
  parseMinSalary,
  splitTerms,
} from '../src/core/filters.ts';
import type { RawJob, SearchFilters } from '../src/core/types.ts';
import { ScanSummary, defaultFilters, normalizeFilters } from '../src/core/types.ts';

function raw(over: Partial<RawJob> = {}): RawJob {
  return {
    portal: 'test',
    external_id: 'ext-1',
    url: 'https://example.cl/empleos/1',
    title: 'Programador Rust',
    company: 'Andes Fintech',
    location: 'Santiago, Chile',
    description: 'Buscamos programador con experiencia en Rust para construir APIs.',
    tags: ['rust'],
    ...over,
  };
}

function filters(over: Partial<SearchFilters> = {}): SearchFilters {
  return { ...defaultFilters(), ...over };
}

describe('splitTerms y formatClp', () => {
  it('separa términos por coma, punto y coma y salto de línea, sin duplicados', () => {
    assert.deepEqual(splitTerms('Rust, Node; rust\nPython,  , node'), ['Rust', 'Node', 'Python']);
    assert.deepEqual(splitTerms(''), []);
    assert.deepEqual(splitTerms('   '), []);
  });

  it('formatea pesos chilenos con separador de miles', () => {
    assert.equal(formatClp(1200000), '$1.200.000');
    assert.equal(formatClp(650000.6), '$650.001');
    assert.equal(formatClp(999), '$999');
  });
});

describe('parseMinSalary', () => {
  it('devuelve null si el campo está vacío', () => {
    assert.equal(parseMinSalary(''), null);
    assert.equal(parseMinSalary('   '), null);
  });

  it('acepta números con puntos, comas o $', () => {
    assert.equal(parseMinSalary('1200000'), 1_200_000);
    assert.equal(parseMinSalary('$1.200.000'), 1_200_000);
    assert.equal(parseMinSalary(' 1,000,000 '), 1_000_000);
  });

  it('rechaza texto no numérico, cero y valores sin dígitos', () => {
    assert.throws(() => parseMinSalary('abc'), /inválido/i);
    assert.throws(() => parseMinSalary('900k'), /inválido/i);
    assert.throws(() => parseMinSalary('...'), /no contiene dígitos/i);
    assert.throws(() => parseMinSalary('0'), /fuera de rango/i);
  });
});

describe('detectMonthlyClp', () => {
  it('detecta pesos chilenos con $, CLP, millones y sufijos k/M', () => {
    assert.equal(detectMonthlyClp('Sueldo: $1.200.000 líquidos'), 1_200_000);
    assert.equal(detectMonthlyClp('Rango $2.800.000 – $3.500.000'), 2_800_000);
    assert.equal(detectMonthlyClp('Pago CLP 950.000 al mes'), 950_000);
    assert.equal(detectMonthlyClp('Entre 1,2 millones de pesos'), 1_200_000);
    assert.equal(detectMonthlyClp('Sueldo de 1200k mensual'), 1_200_000);
    assert.equal(detectMonthlyClp('Hasta 1.5M por mes'), 1_500_000);
  });

  it('ignora montos en dólares, anuales y números sin moneda', () => {
    assert.equal(detectMonthlyClp('Salario USD 4.000 – 5.000 mensuales'), null);
    assert.equal(detectMonthlyClp('US$ 3.000 mensuales'), null);
    assert.equal(detectMonthlyClp('Sueldo anual de $24.000.000'), null);
    assert.equal(detectMonthlyClp('Turno de 2024, 40 horas'), null);
    assert.equal(detectMonthlyClp('sin información de renta'), null);
    assert.equal(detectMonthlyClp(''), null);
    assert.equal(detectMonthlyClp(null), null);
  });
});

describe('normalizeRawJob, jobHash y jobFingerprint', () => {
  it('limpia HTML, recorta espacios y genera external_id si falta', () => {
    const out = normalizeRawJob(raw({ external_id: '', description: '<p>Hola <b>mundo</b></p>', title: '  Programador   Rust  ' }));
    assert.equal(out.title, 'Programador Rust');
    assert.equal(out.description, 'Hola mundo');
    assert.ok(out.external_id.length > 0);
    assert.equal(out.url, 'https://example.cl/empleos/1');
  });

  it('usa la URL canónica (sin seguimiento) y una referencia estable si no hay URL', () => {
    const a = jobHash(raw({ url: 'https://Example.cl/empleos/1/?utm_source=x&gclid=1#top' }));
    const b = jobHash(raw({ url: 'https://example.cl/empleos/1' }));
    assert.equal(a, b);
    const c = jobHash(raw({ url: '', external_id: 'x1' }));
    const d = jobHash(raw({ url: '', external_id: 'x1' }));
    const e = jobHash(raw({ url: '', external_id: 'x2' }));
    assert.equal(c, d);
    assert.notEqual(c, e);
  });

  it('la huella ignora modalidad en el título y el género (m/f/d)', () => {
    const a = jobFingerprint('Programador Remoto (m/f/d)', 'ACME SpA', 'Santiago');
    const b = jobFingerprint('programador', 'acme spa', 'Santiago');
    assert.equal(a, b);
    const c = jobFingerprint('Programador', 'Otra Empresa', 'Santiago');
    assert.notEqual(a, c);
  });
});

describe('checkJobFilters', () => {
  it('acepta una oferta normal con filtros por defecto', () => {
    assert.equal(checkJobFilters(raw(), filters()).ok, true);
  });

  it('descarta por términos de exclusión e inclusión', () => {
    const ex = checkJobFilters(raw(), filters({ exclude_terms: ['Rust'] }));
    assert.equal(ex.ok, false);
    assert.match(ex.reason ?? '', /excluido/i);
    assert.equal(checkJobFilters(raw(), filters({ exclude_terms: ['php'] })).ok, true);

    assert.equal(checkJobFilters(raw(), filters({ include_terms: ['python'] })).ok, false);
    assert.equal(checkJobFilters(raw(), filters({ include_terms: ['python', 'rust'] })).ok, true);
  });

  it('descarta empresas en la lista negra sin distinguir mayúsculas ni tildes', () => {
    const v = checkJobFilters(raw(), filters({ blacklist_companies: ['FINTECH'] }));
    assert.equal(v.ok, false);
    assert.match(v.reason ?? '', /blacklist/i);
  });

  it('descarta si el sueldo informado es menor al mínimo, pero no si no hay sueldo', () => {
    const bajo = checkJobFilters(raw({ salary_text: '$900.000' }), filters({ min_salary: 1_000_000 }));
    assert.equal(bajo.ok, false);
    assert.match(bajo.reason ?? '', /sueldo informado/i);

    const alto = checkJobFilters(raw({ salary_text: '$1.500.000' }), filters({ min_salary: 1_000_000 }));
    assert.equal(alto.ok, true);

    const sinSueldo = checkJobFilters(raw({ salary_text: null, description: 'Sin renta informada.' }), filters({ min_salary: 1_000_000 }));
    assert.equal(sinSueldo.ok, true);
  });

  it('aplica la ubicación deseada salvo que la oferta sea remota', () => {
    assert.equal(checkJobFilters(raw(), filters({ location: 'Valparaíso' })).ok, false);
    assert.equal(checkJobFilters(raw(), filters({ location: 'Santiago' })).ok, true);
    assert.equal(checkJobFilters(raw({ location: 'Remoto · Chile' }), filters({ location: 'Valparaíso' })).ok, true);
    assert.equal(checkJobFilters(raw({ location: null }), filters({ location: 'Valparaíso' })).ok, true);
  });
});

describe('jobMatchesModality', () => {
  it('filtra por modalidad verificada', () => {
    assert.equal(jobMatchesModality({ verified_modality: 'onsite' }, 'all'), true);
    assert.equal(jobMatchesModality({ verified_modality: null }, 'all'), true);
    assert.equal(jobMatchesModality({ verified_modality: 'real_remote' }, 'remote_only'), true);
    assert.equal(jobMatchesModality({ verified_modality: 'fake_remote' }, 'remote_only'), false);
    assert.equal(jobMatchesModality({ verified_modality: 'hybrid' }, 'hybrid'), true);
    assert.equal(jobMatchesModality({ verified_modality: 'real_remote' }, 'hybrid'), false);
    assert.equal(jobMatchesModality({ verified_modality: 'onsite' }, 'onsite'), true);
    assert.equal(jobMatchesModality({ verified_modality: null }, 'onsite'), false);
  });
});

describe('normalizeFilters', () => {
  it('usa los valores por defecto con null o basura', () => {
    assert.deepEqual(normalizeFilters(null), defaultFilters());
    assert.deepEqual(normalizeFilters(undefined), defaultFilters());
  });

  it('fuerza «programador» si no hay palabras clave y sanea cada campo', () => {
    const f = normalizeFilters({
      keywords: ['  ', ''],
      portals: ['getonboard', ' ', 'remoteok'],
      include_terms: 'no-es-array' as unknown as string[],
      exclude_terms: ['php', ''],
      blacklist_companies: ['ACME'],
      min_salary: -5,
      location: '   ',
      max_per_portal: 999,
      modality: 'remote_only',
      use_agent: 1 as unknown as boolean,
      agent_max: 100,
    });
    assert.deepEqual(f.keywords, ['programador']);
    assert.deepEqual(f.portals, ['getonboard', 'remoteok']);
    assert.deepEqual(f.include_terms, []);
    assert.deepEqual(f.exclude_terms, ['php']);
    assert.deepEqual(f.blacklist_companies, ['ACME']);
    assert.equal(f.min_salary, null);
    assert.equal(f.location, null);
    assert.equal(f.max_per_portal, 50);
    assert.equal(f.agent_max, 25);
    assert.equal(f.modality, 'remote_only');
    assert.equal(f.use_agent, true);
  });

  it('corrige modalidad desconocida, sueldo y topes', () => {
    const f = normalizeFilters({
      keywords: ['rust'],
      modality: 'teletrabajo' as unknown as SearchFilters['modality'],
      min_salary: 1_234_567.6,
      max_per_portal: 2.4,
      agent_max: 0,
      location: '  Santiago  ',
    });
    assert.equal(f.modality, 'all');
    assert.equal(f.min_salary, 1_234_568);
    assert.equal(f.max_per_portal, 2);
    assert.equal(f.agent_max, 8);
    assert.equal(f.location, 'Santiago');
  });
});

describe('ScanSummary.headline', () => {
  it('no suma los leads del agente a las ofertas nuevas (already included)', () => {
    const h = ScanSummary.from({ inserted: 3, agent_leads: 1, merged: 2, filtered: 1, evaluated: 3 }).headline();
    assert.equal(h, 'Barrido: 3 nuevas (1 del agente) · 2 ya conocidas · 1 descartadas por filtros · 3 evaluadas');
  });

  it('omite lo que está en cero y desglosa el agente solo si aportó', () => {
    assert.equal(ScanSummary.from({ inserted: 6, evaluated: 6 }).headline(), 'Barrido: 6 nuevas · 6 evaluadas');
    assert.equal(
      ScanSummary.from({ inserted: 2, agent_leads: 2, evaluated: 2, eval_failed: 1 }).headline(),
      'Barrido: 2 nuevas (2 del agente) · 2 evaluadas · 1 con error',
    );
  });

  it('tiene un formato propio en modo reevaluación', () => {
    assert.equal(ScanSummary.from({ eval_only: true, evaluated: 4 }).headline(), 'Reevaluación · 4 evaluadas');
    assert.equal(ScanSummary.from({ eval_only: true, evaluated: 4, eval_failed: 1 }).headline(), 'Reevaluación · 4 evaluadas · 1 con error');
  });
});
