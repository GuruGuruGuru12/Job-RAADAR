//! Persistencia en SQLite usando el módulo integrado `node:sqlite` (sin dependencias nativas).

import { DatabaseSync } from 'node:sqlite';
import type {
  CvProfile,
  CvProfileData,
  CvProposalData,
  EvalStatus,
  Job,
  JobEvaluation,
  RawJob,
  TailoredCv,
  VerifiedModality,
  Contract,
  Schedule,
} from './types.ts';
import { CONTRACTS, SCHEDULES, VERIFIED_MODALITIES } from './types.ts';
import { detectWorkTerms } from './schedule.ts';
import { detectMonthlyClp, jobFingerprint, jobHash, normalizeRawJob } from './filters.ts';
import { nowIso } from './util.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  portal TEXT NOT NULL,
  external_id TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  location TEXT,
  modality_raw TEXT,
  verified_modality TEXT,
  modality_evidence TEXT,
  modality_confidence REAL,
  salary_text TEXT,
  salary_min INTEGER,
  schedule TEXT NOT NULL DEFAULT 'unknown',
  schedule_inferred INTEGER NOT NULL DEFAULT 0,
  weekly_hours REAL,
  contract TEXT NOT NULL DEFAULT 'unknown',
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  published_at TEXT,
  scraped_at TEXT NOT NULL,
  hash TEXT NOT NULL,
  fingerprint TEXT NOT NULL DEFAULT '',
  eval_status TEXT NOT NULL DEFAULT 'pending',
  eval_score REAL,
  eval_summary TEXT,
  eval_matched TEXT,
  eval_missing TEXT,
  eval_red_flags TEXT,
  eval_provider TEXT,
  eval_model TEXT,
  eval_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_jobs_hash ON jobs(hash);
CREATE INDEX IF NOT EXISTS idx_jobs_fingerprint ON jobs(fingerprint);
CREATE INDEX IF NOT EXISTS idx_jobs_eval_status ON jobs(eval_status);
CREATE TABLE IF NOT EXISTS cv_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tailored_cvs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER,
  profile_id INTEGER,
  title TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL,
  file_path TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tailored_job ON tailored_cvs(job_id);
`;

type Row = Record<string, unknown>;

function parseJsonArray(v: unknown): string[] {
  if (typeof v !== 'string' || !v) return [];
  try {
    const parsed = JSON.parse(v);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function rowToJob(r: Row): Job {
  const modality = typeof r.verified_modality === 'string' ? (r.verified_modality as VerifiedModality) : null;
  return {
    id: Number(r.id),
    portal: String(r.portal),
    external_id: String(r.external_id),
    url: String(r.url ?? ''),
    title: String(r.title),
    company: String(r.company),
    location: (r.location as string | null) ?? null,
    modality_raw: (r.modality_raw as string | null) ?? null,
    verified_modality: modality && VERIFIED_MODALITIES.includes(modality) ? modality : null,
    modality_evidence: (r.modality_evidence as string | null) ?? null,
    modality_confidence: r.modality_confidence === null || r.modality_confidence === undefined ? null : Number(r.modality_confidence),
    salary_text: (r.salary_text as string | null) ?? null,
    salary_min: r.salary_min === null || r.salary_min === undefined ? null : Number(r.salary_min),
    schedule: SCHEDULES.includes(r.schedule as Schedule) ? (r.schedule as Schedule) : 'unknown',
    schedule_inferred: Number(r.schedule_inferred) === 1,
    weekly_hours: r.weekly_hours === null || r.weekly_hours === undefined ? null : Number(r.weekly_hours),
    contract: CONTRACTS.includes(r.contract as Contract) ? (r.contract as Contract) : 'unknown',
    description: String(r.description ?? ''),
    tags: parseJsonArray(r.tags),
    published_at: (r.published_at as string | null) ?? null,
    scraped_at: String(r.scraped_at),
    hash: String(r.hash),
    eval_status: (r.eval_status as EvalStatus) ?? 'pending',
    eval_score: r.eval_score === null || r.eval_score === undefined ? null : Number(r.eval_score),
    eval_summary: (r.eval_summary as string | null) ?? null,
    eval_matched: parseJsonArray(r.eval_matched),
    eval_missing: parseJsonArray(r.eval_missing),
    eval_red_flags: parseJsonArray(r.eval_red_flags),
    eval_provider: (r.eval_provider as string | null) ?? null,
    eval_model: (r.eval_model as string | null) ?? null,
    eval_at: (r.eval_at as string | null) ?? null,
  };
}

function rowToProfile(r: Row): CvProfile {
  let data: CvProfileData;
  try {
    data = JSON.parse(String(r.data)) as CvProfileData;
  } catch {
    data = {} as CvProfileData;
  }
  return {
    id: Number(r.id),
    name: String(r.name),
    data,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

function rowToTailored(r: Row): TailoredCv {
  let data: CvProposalData;
  try {
    data = JSON.parse(String(r.data)) as CvProposalData;
  } catch {
    data = {} as CvProposalData;
  }
  return {
    id: Number(r.id),
    job_id: r.job_id === null || r.job_id === undefined ? null : Number(r.job_id),
    profile_id: r.profile_id === null || r.profile_id === undefined ? null : Number(r.profile_id),
    title: String(r.title),
    company: String(r.company ?? ''),
    data,
    file_path: (r.file_path as string | null) ?? null,
    created_at: String(r.created_at),
  };
}

export interface UpsertResult {
  status: 'inserted' | 'merged';
  id: number;
}

export class Database {
  private db: DatabaseSync;
  readonly path: string;
  /** Avisos de migración (p. ej. una base de la versión Rust apartada). */
  readonly notices: string[] = [];

  constructor(file: string) {
    this.path = file;
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA busy_timeout = 4000');
    this.migrate();
  }

  private migrate(): void {
    // Si existe una tabla `jobs` de la versión Rust (sin nuestras columnas), se aparta sin borrar datos.
    try {
      const cols = this.db.prepare(`PRAGMA table_info(jobs)`).all() as Row[];
      const names = new Set(cols.map((c) => String(c.name)));
      if (cols.length > 0 && !names.has('fingerprint')) {
        const legacy = `jobs_rust_legacy_${Date.now()}`;
        this.db.exec(`ALTER TABLE jobs RENAME TO ${legacy}`);
        this.notices.push(`La tabla «jobs» existente no corresponde a esta versión; se conservó como «${legacy}».`);
      }
    } catch {
      // sin tabla previa
    }
    this.db.exec(SCHEMA);
    this.addWorkTermColumns();
  }

  /** Bases anteriores: agrega jornada/horas/contrato y los deduce de lo ya guardado. */
  private addWorkTermColumns(): void {
    const names = new Set((this.db.prepare(`PRAGMA table_info(jobs)`).all() as Row[]).map((c) => String(c.name)));
    const add: [string, string][] = [
      ['schedule', `TEXT NOT NULL DEFAULT 'unknown'`],
      ['schedule_inferred', 'INTEGER NOT NULL DEFAULT 0'],
      ['weekly_hours', 'REAL'],
      ['contract', `TEXT NOT NULL DEFAULT 'unknown'`],
    ].filter(([n]) => !names.has(n)) as [string, string][];
    if (add.length === 0) return;
    this.db.exec('BEGIN');
    try {
      for (const [n, def] of add) this.db.exec(`ALTER TABLE jobs ADD COLUMN ${n} ${def}`);
      const upd = this.db.prepare(
        'UPDATE jobs SET schedule = ?, schedule_inferred = ?, weekly_hours = ?, contract = ? WHERE id = ?',
      );
      for (const r of this.db.prepare('SELECT id, title, description, tags FROM jobs').all() as Row[]) {
        const t = detectWorkTerms({ title: String(r.title), description: String(r.description ?? ''), tags: parseJsonArray(r.tags) });
        upd.run(t.schedule, t.schedule_inferred ? 1 : 0, t.weekly_hours, t.contract, Number(r.id));
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ya cerrada
    }
  }

  // ---------- settings ----------

  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as Row | undefined;
    return row ? String(row.value) : null;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  deleteSetting(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  // ---------- jobs ----------

  /**
   * Inserta una oferta o fusiona con una existente (misma URL canónica o misma huella
   * título+empresa+ubicación). Devuelve el id y si fue nueva o fusionada.
   */
  insertJob(rawInput: RawJob): UpsertResult {
    const raw = normalizeRawJob(rawInput);
    const hash = jobHash(raw);
    const fp = jobFingerprint(raw.title, raw.company, raw.location);
    const now = nowIso();
    const detectedSalary = detectMonthlyClp(raw.salary_text) ?? detectMonthlyClp(raw.description);
    const terms = detectWorkTerms(raw);
    const existing = this.db
      .prepare('SELECT * FROM jobs WHERE hash = ? OR (fingerprint = ? AND fingerprint <> \'\') ORDER BY id LIMIT 1')
      .get(hash, fp) as Row | undefined;

    if (existing) {
      const id = Number(existing.id);
      const keepLonger = (oldV: unknown, newV: string | null | undefined): string | null => {
        const o = typeof oldV === 'string' ? oldV : '';
        const n = newV ?? '';
        return n.length > o.length ? n : o || null;
      };
      this.db
        .prepare(
          `UPDATE jobs SET
             location = COALESCE(location, ?), modality_raw = COALESCE(modality_raw, ?),
             salary_text = COALESCE(salary_text, ?), salary_min = COALESCE(salary_min, ?),
             published_at = COALESCE(published_at, ?), description = ?, tags = ?, scraped_at = ?
           WHERE id = ?`,
        )
        .run(
          raw.location ?? null,
          raw.modality_raw ?? null,
          raw.salary_text ?? null,
          (existing.salary_min as number | null) ?? detectedSalary,
          raw.published_at ?? null,
          keepLonger(existing.description, raw.description) ?? '',
          JSON.stringify(raw.tags && raw.tags.length > 0 ? raw.tags : parseJsonArray(existing.tags)),
          now,
          id,
        );
      // La jornada nueva reemplaza a la guardada si esta falta o era inferida y la nueva viene del portal.
      const oldSchedule = String(existing.schedule ?? 'unknown');
      const takeSchedule =
        terms.schedule !== 'unknown' &&
        (oldSchedule === 'unknown' || (Number(existing.schedule_inferred) === 1 && !terms.schedule_inferred));
      this.db
        .prepare(
          `UPDATE jobs SET schedule = ?, schedule_inferred = ?, weekly_hours = COALESCE(weekly_hours, ?),
             contract = CASE WHEN contract = 'unknown' THEN ? ELSE contract END
           WHERE id = ?`,
        )
        .run(
          takeSchedule ? terms.schedule : oldSchedule,
          takeSchedule ? (terms.schedule_inferred ? 1 : 0) : Number(existing.schedule_inferred ?? 0),
          terms.weekly_hours,
          terms.contract,
          id,
        );
      return { status: 'merged', id };
    }

    const res = this.db
      .prepare(
        `INSERT INTO jobs (portal, external_id, url, title, company, location, modality_raw, salary_text,
            salary_min, schedule, schedule_inferred, weekly_hours, contract,
            description, tags, published_at, scraped_at, hash, fingerprint, eval_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      )
      .run(
        raw.portal,
        raw.external_id,
        raw.url,
        raw.title,
        raw.company,
        raw.location ?? null,
        raw.modality_raw ?? null,
        raw.salary_text ?? null,
        detectedSalary,
        terms.schedule,
        terms.schedule_inferred ? 1 : 0,
        terms.weekly_hours,
        terms.contract,
        raw.description ?? '',
        JSON.stringify(raw.tags ?? []),
        raw.published_at ?? null,
        now,
        hash,
        fp,
      );
    return { status: 'inserted', id: Number(res.lastInsertRowid) };
  }

  allJobs(): Job[] {
    return (this.db.prepare('SELECT * FROM jobs ORDER BY id DESC').all() as Row[]).map(rowToJob);
  }

  getJob(id: number): Job | null {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Row | undefined;
    return row ? rowToJob(row) : null;
  }

  pendingJobs(): Job[] {
    return (this.db.prepare(`SELECT * FROM jobs WHERE eval_status <> 'evaluated' ORDER BY id`).all() as Row[]).map(rowToJob);
  }

  /** Hay una oferta que no está evaluada con el proveedor/modelo indicados. */
  jobsPendingFor(provider: string, model: string): Job[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM jobs WHERE eval_status <> 'evaluated' OR eval_provider IS NULL
             OR eval_provider <> ? OR eval_model <> ? ORDER BY id`,
        )
        .all(provider, model) as Row[]
    ).map(rowToJob);
  }

  updateJobEvaluation(id: number, ev: JobEvaluation, provider: string, model: string): void {
    const job = this.getJob(id);
    this.db
      .prepare(
        `UPDATE jobs SET verified_modality = ?, modality_evidence = ?, modality_confidence = ?,
           eval_status = 'evaluated', eval_score = ?, eval_summary = ?, eval_matched = ?, eval_missing = ?,
           eval_red_flags = ?, eval_provider = ?, eval_model = ?, eval_at = ?, salary_min = ?
         WHERE id = ?`,
      )
      .run(
        ev.modality,
        ev.modality_evidence || null,
        ev.modality_confidence,
        ev.score,
        ev.summary,
        JSON.stringify(ev.matched),
        JSON.stringify(ev.missing),
        JSON.stringify(ev.red_flags),
        provider,
        model,
        nowIso(),
        job?.salary_min ?? null,
        id,
      );
  }

  markEvalFailed(id: number): void {
    this.db.prepare(`UPDATE jobs SET eval_status = 'failed' WHERE id = ?`).run(id);
  }

  deleteJob(id: number): void {
    this.db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
  }

  modalityCounts(): Record<VerifiedModality | 'none', number> {
    const out = { none: 0 } as Record<VerifiedModality | 'none', number>;
    for (const m of VERIFIED_MODALITIES) out[m] = 0;
    const rows = this.db
      .prepare('SELECT verified_modality AS m, COUNT(*) AS n FROM jobs GROUP BY verified_modality')
      .all() as Row[];
    for (const r of rows) {
      const key = (r.m === null ? 'none' : String(r.m)) as VerifiedModality | 'none';
      out[key] = Number(r.n);
    }
    return out;
  }

  // ---------- CV ----------

  listCvProfiles(): CvProfile[] {
    return (this.db.prepare('SELECT * FROM cv_profiles ORDER BY id DESC').all() as Row[]).map(rowToProfile);
  }

  getCvProfile(id: number): CvProfile | null {
    const row = this.db.prepare('SELECT * FROM cv_profiles WHERE id = ?').get(id) as Row | undefined;
    return row ? rowToProfile(row) : null;
  }

  saveCvProfile(input: { id?: number | null; name: string; data: CvProfileData }): number {
    const now = nowIso();
    const name = input.name.trim() || 'CV sin nombre';
    if (input.id) {
      this.db
        .prepare('UPDATE cv_profiles SET name = ?, data = ?, updated_at = ? WHERE id = ?')
        .run(name, JSON.stringify(input.data), now, input.id);
      return input.id;
    }
    const res = this.db
      .prepare('INSERT INTO cv_profiles (name, data, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(name, JSON.stringify(input.data), now, now);
    return Number(res.lastInsertRowid);
  }

  deleteCvProfile(id: number): void {
    this.db.prepare('DELETE FROM cv_profiles WHERE id = ?').run(id);
  }

  listTailoredCvs(): TailoredCv[] {
    return (this.db.prepare('SELECT * FROM tailored_cvs ORDER BY id DESC').all() as Row[]).map(rowToTailored);
  }

  getTailoredCv(id: number): TailoredCv | null {
    const row = this.db.prepare('SELECT * FROM tailored_cvs WHERE id = ?').get(id) as Row | undefined;
    return row ? rowToTailored(row) : null;
  }

  saveTailoredCv(input: {
    id?: number | null;
    job_id: number | null;
    profile_id: number | null;
    title: string;
    company: string;
    data: CvProposalData;
  }): number {
    if (input.id) {
      this.db
        .prepare('UPDATE tailored_cvs SET data = ?, title = ?, company = ? WHERE id = ?')
        .run(JSON.stringify(input.data), input.title, input.company, input.id);
      return input.id;
    }
    const res = this.db
      .prepare(
        'INSERT INTO tailored_cvs (job_id, profile_id, title, company, data, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(input.job_id, input.profile_id, input.title, input.company, JSON.stringify(input.data), nowIso());
    return Number(res.lastInsertRowid);
  }

  setTailoredFilePath(id: number, filePath: string | null): void {
    this.db.prepare('UPDATE tailored_cvs SET file_path = ? WHERE id = ?').run(filePath, id);
  }

  deleteTailoredCv(id: number): void {
    this.db.prepare('DELETE FROM tailored_cvs WHERE id = ?').run(id);
  }
}

export function openDatabase(file: string): Database {
  return new Database(file);
}
