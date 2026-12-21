//! Persistencia SQLite: dedupe, evaluaciones, ajustes, CV y migración de una base legacy.

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { Database } from '../src/core/db.ts';
import type { CvProfileData, CvProposalData, JobEvaluation, RawJob } from '../src/core/types.ts';
import { tempDir } from './helpers.ts';

function rawJob(over: Partial<RawJob> = {}): RawJob {
  return {
    portal: 'getonboard',
    external_id: '1',
    url: 'https://www.getonbrd.com/empleos/1',
    title: 'Programador Backend Rust',
    company: 'Andes Fintech',
    location: 'Santiago',
    description: 'Desc corta',
    ...over,
  };
}

const EV: JobEvaluation = {
  score: 82,
  modality: 'real_remote',
  modality_evidence: 'Modalidad 100% remoto',
  modality_confidence: 0.9,
  summary: 'Buen encaje.',
  matched: ['rust'],
  missing: ['inglés'],
  red_flags: [],
};

const CV_DATA: CvProfileData = {
  full_name: 'Ana Pérez',
  headline: 'Desarrolladora Backend',
  email: 'ana@example.cl',
  phone: '',
  location: 'Santiago',
  links: [],
  summary: 'Resumen base',
  skills: ['Rust', 'SQL'],
  experience: [{ role: 'Dev', company: 'ACME', period: '2022 - 2024', bullets: ['Hice APIs'] }],
  education: [],
};

const PROPOSAL: CvProposalData = {
  summary: 'Resumen adaptado',
  experience: [{ role: 'Dev', company: 'ACME', period: '2022 - 2024', bullets: ['Hice APIs en Rust'] }],
  skills_order: ['Rust', 'SQL'],
  keywords_added: [],
  gaps: [],
  notes: 'notas',
};

describe('Database', () => {
  const tmp = tempDir();
  let db: Database;

  before(() => {
    db = new Database(tmp.file('jobs.db'));
  });

  after(() => {
    db.close();
    tmp.cleanup();
  });

  it('inserta ofertas pendientes y las devuelve desde getJob', () => {
    const res = db.insertJob(rawJob({ salary_text: '$1.500.000' }));
    assert.equal(res.status, 'inserted');
    const job = db.getJob(res.id);
    assert.ok(job);
    assert.equal(job.title, 'Programador Backend Rust');
    assert.equal(job.eval_status, 'pending');
    assert.equal(job.salary_min, 1_500_000);
    assert.equal(job.verified_modality, null);
    assert.deepEqual(job.tags, []);
  });

  it('fusiona por URL canónica (ignorando parámetros de seguimiento)', () => {
    const first = db.insertJob(rawJob({ external_id: '10', url: 'https://www.getonbrd.com/empleos/10', title: 'Analista Python', company: 'Beta' }));
    const again = db.insertJob(
      rawJob({ external_id: 'otro', url: 'https://www.getonbrd.com/empleos/10?utm_source=newsletter#arriba', title: 'Analista Python', company: 'Beta' }),
    );
    assert.equal(first.status, 'inserted');
    assert.equal(again.status, 'merged');
    assert.equal(again.id, first.id);
    assert.equal(db.allJobs().filter((j) => j.id === first.id).length, 1);
  });

  it('fusiona la misma vacante publicada en otro portal (huella título+empresa+ubicación) y conserva la descripción más larga', () => {
    const a = db.insertJob(rawJob({ portal: 'getonboard', external_id: '20', url: 'https://www.getonbrd.com/empleos/20', title: 'Programador Java (Remoto)', company: 'Gamma SpA', location: 'Santiago' }));
    const b = db.insertJob(
      rawJob({
        portal: 'remoteok',
        external_id: '21',
        url: 'https://remoteok.com/remote-jobs/21',
        title: 'Programador Java',
        company: 'gamma spa',
        location: 'Santiago',
        description: 'Una descripción bastante más larga de la misma vacante publicada en dos portales.',
      }),
    );
    assert.equal(a.status, 'inserted');
    assert.equal(b.status, 'merged');
    assert.equal(b.id, a.id);
    const job = db.getJob(a.id);
    assert.ok(job);
    assert.match(job.description, /bastante más larga/);
    assert.equal(job.portal, 'getonboard');
  });

  it('registra la evaluación, los conteos por modalidad y deja de listar la oferta como pendiente', () => {
    const res = db.insertJob(rawJob({ external_id: '30', url: 'https://www.getonbrd.com/empleos/30', title: 'Ingeniero Go', company: 'Delta' }));
    assert.ok(db.pendingJobs().some((j) => j.id === res.id));

    db.updateJobEvaluation(res.id, EV, 'mock', 'mock');
    const job = db.getJob(res.id);
    assert.ok(job);
    assert.equal(job.eval_status, 'evaluated');
    assert.equal(job.eval_score, 82);
    assert.equal(job.verified_modality, 'real_remote');
    assert.equal(job.modality_evidence, 'Modalidad 100% remoto');
    assert.equal(job.modality_confidence, 0.9);
    assert.deepEqual(job.eval_matched, ['rust']);
    assert.deepEqual(job.eval_missing, ['inglés']);
    assert.equal(job.eval_provider, 'mock');
    assert.equal(job.eval_model, 'mock');
    assert.ok(job.eval_at);

    assert.ok(!db.pendingJobs().some((j) => j.id === res.id));
    assert.ok(!db.jobsPendingFor('mock', 'mock').some((j) => j.id === res.id));
    assert.ok(db.jobsPendingFor('openai', 'gpt-5').some((j) => j.id === res.id));

    assert.equal(db.modalityCounts().real_remote, 1);
    assert.equal(db.modalityCounts().none, 3);
  });

  it('marca evaluación fallida como pendiente y permite borrar', () => {
    const res = db.insertJob(rawJob({ external_id: '40', url: 'https://www.getonbrd.com/empleos/40', title: 'Soporte', company: 'Epsilon' }));
    db.markEvalFailed(res.id);
    assert.equal(db.getJob(res.id)?.eval_status, 'failed');
    assert.ok(db.pendingJobs().some((j) => j.id === res.id));
    assert.ok(db.jobsPendingFor('mock', 'mock').some((j) => j.id === res.id));

    db.deleteJob(res.id);
    assert.equal(db.getJob(res.id), null);
  });

  it('guarda, lee y borra ajustes', () => {
    assert.equal(db.getSetting('inexistente'), null);
    db.setSetting('clave', 'valor');
    assert.equal(db.getSetting('clave'), 'valor');
    db.setSetting('clave', 'otro');
    assert.equal(db.getSetting('clave'), 'otro');
    db.deleteSetting('clave');
    assert.equal(db.getSetting('clave'), null);
  });

  it('gestiona perfiles de CV (alta, edición, listado y borrado)', () => {
    const id = db.saveCvProfile({ name: '  CV principal  ', data: CV_DATA });
    const saved = db.getCvProfile(id);
    assert.ok(saved);
    assert.equal(saved.name, 'CV principal');
    assert.equal(saved.data.full_name, 'Ana Pérez');

    const sinNombre = db.saveCvProfile({ name: '   ', data: CV_DATA });
    assert.equal(db.getCvProfile(sinNombre)?.name, 'CV sin nombre');

    db.saveCvProfile({ id, name: 'CV actualizado', data: { ...CV_DATA, summary: 'Otro' } });
    const updated = db.getCvProfile(id);
    assert.equal(updated?.name, 'CV actualizado');
    assert.equal(updated?.data.summary, 'Otro');
    assert.equal(db.listCvProfiles().length, 2);

    db.deleteCvProfile(sinNombre);
    assert.equal(db.getCvProfile(sinNombre), null);
    assert.equal(db.getCvProfile(99999), null);
  });

  it('gestiona versiones adaptadas de CV (una por oferta+perfil, con ruta de archivo)', () => {
    const profileId = db.saveCvProfile({ name: 'Base', data: CV_DATA });
    const job = db.insertJob(rawJob({ external_id: '50', url: 'https://www.getonbrd.com/empleos/50', title: 'Dev Rust', company: 'Zeta' }));

    const id = db.saveTailoredCv({ job_id: job.id, profile_id: profileId, title: 'Dev Rust', company: 'Zeta', data: PROPOSAL });
    const saved = db.getTailoredCv(id);
    assert.ok(saved);
    assert.equal(saved.job_id, job.id);
    assert.equal(saved.profile_id, profileId);
    assert.equal(saved.data.summary, 'Resumen adaptado');
    assert.equal(saved.file_path, null);

    // Actualizar la misma versión no crea otra.
    db.saveTailoredCv({ id, job_id: job.id, profile_id: profileId, title: 'Dev Rust', company: 'Zeta', data: { ...PROPOSAL, notes: 'nuevas notas' } });
    assert.equal(db.listTailoredCvs().filter((t) => t.job_id === job.id).length, 1);
    assert.equal(db.getTailoredCv(id)?.data.notes, 'nuevas notas');

    db.setTailoredFilePath(id, '/tmp/cv.docx');
    assert.equal(db.getTailoredCv(id)?.file_path, '/tmp/cv.docx');

    db.deleteTailoredCv(id);
    assert.equal(db.getTailoredCv(id), null);
  });
});

describe('Database · migración de una base de la versión Rust', () => {
  it('aparta la tabla jobs incompatible sin borrar sus datos', () => {
    const tmp = tempDir();
    try {
      const legacy = new DatabaseSync(tmp.file('legacy.db'));
      legacy.exec('CREATE TABLE jobs (id INTEGER PRIMARY KEY, title TEXT)');
      legacy.exec("INSERT INTO jobs (title) VALUES ('aviso de la versión antigua')");
      legacy.close();

      const db = new Database(tmp.file('legacy.db'));
      assert.equal(db.notices.length, 1);
      assert.match(db.notices[0], /jobs_rust_legacy_/);
      // La tabla nueva está vacía y la antigua sigue existiendo con su fila.
      assert.equal(db.allJobs().length, 0);
      db.close();

      const check = new DatabaseSync(tmp.file('legacy.db'));
      const tables = check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
      const legacyName = tables.map((t) => t.name).find((n) => n.startsWith('jobs_rust_legacy_'));
      assert.ok(legacyName, 'debe existir la tabla legacy renombrada');
      const rows = check.prepare(`SELECT title FROM ${legacyName}`).all() as { title: string }[];
      assert.equal(rows.length, 1);
      assert.equal(rows[0].title, 'aviso de la versión antigua');
      check.close();
    } finally {
      tmp.cleanup();
    }
  });
});
