//! Jornada, horas semanales y contrato: detección, filtros, portales y migración de la BD.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { parseArgs, scanFiltersFromCli } from '../src/core/cli.ts';
import { Database } from '../src/core/db.ts';
import { checkJobFilters } from '../src/core/filters.ts';
import { detectWorkTerms } from '../src/core/schedule.ts';
import { mapBneItem } from '../src/core/scrapers/bne.ts';
import { parseChiletrabajosSchedule } from '../src/core/scrapers/chiletrabajos.ts';
import { applyComputrabajoDetail, parseComputrabajoSearch } from '../src/core/scrapers/computrabajo.ts';
import { mapEmpleosPublicosItem } from '../src/core/scrapers/empleospublicos.ts';
import { parseTrabajandoSearch } from '../src/core/scrapers/trabajando.ts';
import type { RawJob, SearchFilters } from '../src/core/types.ts';
import { defaultFilters, normalizeFilters } from '../src/core/types.ts';
import { tempDir } from './helpers.ts';

const fx = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', 'scrapers', name), 'utf8');

function raw(over: Partial<RawJob> = {}): RawJob {
  return {
    portal: 'bne',
    external_id: '1',
    url: 'https://example.cl/1',
    title: 'Analista Programador',
    company: 'ACME',
    description: 'Desarrollo de sistemas.',
    ...over,
  };
}

function filters(over: Partial<SearchFilters> = {}): SearchFilters {
  return normalizeFilters({ ...defaultFilters(), keywords: ['analista programador'], ...over });
}

describe('detectWorkTerms', () => {
  it('usa el dato del portal antes que el texto', () => {
    const t = detectWorkTerms(raw({ schedule_raw: 'Jornada Completa', description: 'media jornada en la tarde' }));
    assert.deepEqual(t, { schedule: 'full_time', schedule_inferred: false, weekly_hours: null, contract: 'unknown' });
  });

  it('horas del portal: «Jornada de 42 horas semanales» → completa, 42 h', () => {
    const t = detectWorkTerms(raw({ schedule_raw: 'Jornada de 42 horas semanales' }));
    assert.equal(t.schedule, 'full_time');
    assert.equal(t.schedule_inferred, false);
    assert.equal(t.weekly_hours, 42);
  });

  it('infiere del texto y lo marca como inferido', () => {
    const cases: [string, string, string][] = [
      ['Vendedor part time', '', 'part_time'],
      ['Analista', 'Trabajo de media jornada, 20 hrs semanales', 'part_time'],
      ['Práctica profesional en TI', 'jornada completa', 'internship'],
      ['Guardia', 'Sistema 4x4 con turnos rotativos', 'shifts'],
      ['Diseñador', 'Proyecto freelance por 3 meses', 'freelance'],
      ['Programador', 'Horario de lunes a viernes de 9 a 18', 'full_time'],
      ['Programador', '45 horas a la semana', 'full_time'],
      ['Developer', 'Full-time position, 40 hours per week', 'full_time'],
    ];
    for (const [title, description, want] of cases) {
      const t = detectWorkTerms(raw({ title, description }));
      assert.equal(t.schedule, want, `${title} / ${description}`);
      assert.equal(t.schedule_inferred, true);
    }
  });

  it('el título manda sobre la descripción y el portal en casos ambiguos', () => {
    const vans = detectWorkTerms(raw({ title: 'Vendedor/a Part Time 20hrs', description: 'Full time: 44 horas semanales' }));
    assert.deepEqual([vans.schedule, vans.weekly_hours], ['part_time', 20]);
    const req = detectWorkTerms(raw({ title: 'Desarrollador Junior', description: 'Experiencia: práctica profesional o proyectos' }));
    assert.equal(req.schedule, 'unknown');
    const prac = detectWorkTerms(raw({ title: 'Práctica Profesional TI', schedule_raw: 'Jornada Completa' }));
    assert.equal(prac.schedule, 'internship');
    assert.equal(detectWorkTerms(raw({ title: 'Vendedor trainee Full Time' })).schedule, 'full_time');
  });

  it('sin pistas queda desconocida y no inferida', () => {
    assert.deepEqual(detectWorkTerms(raw()), {
      schedule: 'unknown',
      schedule_inferred: false,
      weekly_hours: null,
      contract: 'unknown',
    });
  });

  it('detecta el tipo de contrato; «planta» solo desde el portal', () => {
    assert.equal(detectWorkTerms(raw({ description: 'Contrato indefinido tras 3 meses' })).contract, 'permanent');
    assert.equal(detectWorkTerms(raw({ contract_raw: 'contrato a plazo fijo' })).contract, 'fixed_term');
    assert.equal(detectWorkTerms(raw({ contract_raw: 'Contrata Ley 19.664' })).contract, 'fixed_term');
    assert.equal(detectWorkTerms(raw({ contract_raw: 'Planta' })).contract, 'permanent');
    assert.equal(detectWorkTerms(raw({ description: 'Pago a honorarios' })).contract, 'fees');
    assert.equal(detectWorkTerms(raw({ description: 'Planta de producción en Maipú' })).contract, 'unknown');
  });

  it('ignora horas fuera de rango y números que no son horas', () => {
    assert.equal(detectWorkTerms(raw({ description: '120 horas semanales' })).weekly_hours, null);
    assert.equal(detectWorkTerms(raw({ description: '3 años de experiencia, 42 horas.' })).weekly_hours, null);
  });
});

describe('checkJobFilters · jornada, horas, contrato y título', () => {
  const full = raw({ schedule_raw: 'Jornada Completa', description: '45 horas semanales, contrato indefinido' });
  const part = raw({ title: 'Analista programador part time', description: '20 horas semanales' });
  const none = raw();

  it('filtra por jornada y conserva los avisos sin dato', () => {
    const f = filters({ schedules: ['part_time'] });
    assert.equal(checkJobFilters(part, f).ok, true);
    assert.equal(checkJobFilters(full, f).ok, false);
    assert.equal(checkJobFilters(none, f).ok, true);
    assert.equal(checkJobFilters(none, { ...f, exclude_unknown_terms: true }).ok, false);
  });

  it('filtra por rango de horas', () => {
    const f = filters({ min_hours: 30, max_hours: 44 });
    assert.equal(checkJobFilters(full, f).ok, false);
    assert.equal(checkJobFilters(part, f).ok, false);
    assert.equal(checkJobFilters(raw({ description: '40 horas semanales' }), f).ok, true);
    assert.equal(checkJobFilters(none, f).ok, true);
    assert.equal(checkJobFilters(none, { ...f, exclude_unknown_terms: true }).ok, false);
  });

  it('filtra por contrato', () => {
    const f = filters({ contracts: ['fixed_term', 'fees'] });
    assert.equal(checkJobFilters(full, f).ok, false);
    assert.equal(checkJobFilters(raw({ contract_raw: 'Contrata' }), f).ok, true);
    assert.equal(checkJobFilters(none, f).ok, true);
  });

  it('«cargo en el título» exige todas las palabras de una palabra clave en el título', () => {
    const f = filters({ title_match: true, keywords: ['analista programador', 'desarrollador'] });
    assert.equal(checkJobFilters(raw({ title: 'Analistas Programadores Node' }), f).ok, true);
    assert.equal(checkJobFilters(raw({ title: 'Desarrolladora Java' }), f).ok, true);
    assert.equal(checkJobFilters(raw({ title: 'Analista contable', description: 'analista programador' }), f).ok, false);
  });

  it('normalizeFilters valida jornadas, contratos y ordena el rango', () => {
    const f = normalizeFilters({
      ...defaultFilters(),
      schedules: ['part_time', 'x', 'unknown'],
      contracts: ['fees', 'nope'],
      min_hours: '45',
      max_hours: 20,
    } as unknown as SearchFilters);
    assert.deepEqual(f.schedules, ['part_time']);
    assert.deepEqual(f.contracts, ['fees']);
    assert.equal(f.min_hours, 20);
    assert.equal(f.max_hours, 45);
  });
});

describe('CLI · --jornada, --horas-min, --horas-max, --contrato', () => {
  it('traduce los valores en español', () => {
    const cli = parseArgs([
      '--scan-once',
      '--jornada',
      'completa, Parcial',
      '--horas-min=30',
      '--horas-max',
      '45',
      '--contrato',
      'plazo fijo,honorarios',
      '--cargo-en-titulo',
      '--excluir-sin-dato',
    ]);
    const f = scanFiltersFromCli(cli);
    assert.deepEqual(f.schedules, ['full_time', 'part_time']);
    assert.deepEqual(f.contracts, ['fixed_term', 'fees']);
    assert.equal(f.min_hours, 30);
    assert.equal(f.max_hours, 45);
    assert.equal(f.title_match, true);
    assert.equal(f.exclude_unknown_terms, true);
  });

  it('rechaza valores desconocidos', () => {
    assert.throws(() => parseArgs(['--jornada', 'nocturna']), /--jornada/);
    assert.throws(() => parseArgs(['--horas-min', 'cero']), /--horas-min/);
  });
});

describe('portales · dato de jornada y contrato', () => {
  it('BNE: jornadaLaboral', () => {
    const j = mapBneItem(JSON.parse(fx('bne_search.json')).content[0])!;
    assert.equal(j.schedule_raw, 'Jornada Completa');
    assert.equal(detectWorkTerms(j).schedule, 'full_time');
  });

  it('Trabajando: nombreJornada', () => {
    const jobs = parseTrabajandoSearch(fx('trabajando_search.json'), 'programador');
    assert.ok(jobs.some((j) => j.schedule_raw === 'Jornada Completa'));
  });

  it('Computrabajo: etiquetas de contrato y horas', () => {
    const [j] = parseComputrabajoSearch(fx('computrabajo_search.html'), new Date(2026, 11, 20));
    applyComputrabajoDetail(j, fx('computrabajo_detail.html'));
    assert.equal(j.contract_raw, 'contrato a plazo fijo');
    assert.equal(j.schedule_raw, 'Jornada de 42 horas semanales');
    const t = detectWorkTerms(j);
    assert.deepEqual([t.schedule, t.weekly_hours, t.contract, t.schedule_inferred], ['full_time', 42, 'fixed_term', false]);
  });

  it('Chiletrabajos: botón con maletín', () => {
    assert.equal(parseChiletrabajosSchedule(fx('chiletrabajos_detail.html')), 'Full-time');
  });

  it('Empleos Públicos: Tipo de Vacante', () => {
    const j = mapEmpleosPublicosItem(JSON.parse(fx('empleospublicos_api.json')).data[0], 0)!;
    assert.equal(j.contract_raw, 'Contrata');
    assert.equal(detectWorkTerms(j).contract, 'fixed_term');
  });
});

describe('Database · jornada', () => {
  it('guarda jornada, horas y contrato al insertar', () => {
    const tmp = tempDir();
    const db = new Database(tmp.file('a.db'));
    try {
      db.insertJob(raw({ schedule_raw: 'Jornada de 42 horas semanales', contract_raw: 'Plazo fijo' }));
      const [j] = db.allJobs();
      assert.equal(j.schedule, 'full_time');
      assert.equal(j.schedule_inferred, false);
      assert.equal(j.weekly_hours, 42);
      assert.equal(j.contract, 'fixed_term');
    } finally {
      db.close();
      tmp.cleanup();
    }
  });

  it('migra una base sin las columnas nuevas sin perder avisos y las rellena', () => {
    const tmp = tempDir();
    const file = tmp.file('old.db');
    try {
      const db = new Database(file);
      db.insertJob(raw({ title: 'Programador part time', description: '20 horas semanales a honorarios' }));
      db.insertJob(raw({ external_id: '2', url: 'https://example.cl/2', title: 'Soporte TI' }));
      db.close();
      // Simula la base de una versión anterior: sin las cuatro columnas.
      const sq = new DatabaseSync(file);
      for (const c of ['schedule', 'schedule_inferred', 'weekly_hours', 'contract']) sq.exec(`ALTER TABLE jobs DROP COLUMN ${c}`);
      sq.close();

      const db2 = new Database(file);
      try {
        const jobs = db2.allJobs().sort((a, b) => a.id - b.id);
        assert.equal(jobs.length, 2);
        assert.deepEqual(
          [jobs[0].schedule, jobs[0].schedule_inferred, jobs[0].weekly_hours, jobs[0].contract],
          ['part_time', true, 20, 'fees'],
        );
        assert.equal(jobs[1].schedule, 'unknown');
      } finally {
        db2.close();
      }
      // Reabrir de nuevo no vuelve a migrar ni falla.
      new Database(file).close();
    } finally {
      tmp.cleanup();
    }
  });
});
