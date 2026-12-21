//! Capa SQLite (`jobs.db`): esquema, inserción con deduplicación, evaluaciones,
//! perfiles de CV y CV adaptados.

use crate::dedupe::{city_of, dedupe_hash, is_duplicate, DedupeRecord};
use crate::models::*;
use crate::normalize::{normalize_company, normalize_text, now_local_iso};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    external_id TEXT NOT NULL,
    url TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    company TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    portal_modality TEXT,
    verified_modality TEXT,
    remote_evidence TEXT,
    remote_notes TEXT,
    salary_raw TEXT,
    description TEXT NOT NULL DEFAULT '',
    published_at TEXT,
    scraped_at TEXT NOT NULL,
    match_score INTEGER,
    ai_summary TEXT,
    ai_pros TEXT NOT NULL DEFAULT '[]',
    ai_gaps TEXT NOT NULL DEFAULT '[]',
    draft_message TEXT,
    llm_model_used TEXT,
    status TEXT NOT NULL DEFAULT 'new',
    eval_status TEXT NOT NULL DEFAULT 'pending_eval',
    eval_error TEXT,
    also_seen_on TEXT NOT NULL DEFAULT '[]',
    dedupe_hash TEXT NOT NULL DEFAULT '',
    title_norm TEXT NOT NULL DEFAULT '',
    company_norm TEXT NOT NULL DEFAULT '',
    city_norm TEXT NOT NULL DEFAULT '',
    UNIQUE(source, external_id)
);
CREATE INDEX IF NOT EXISTS idx_jobs_dedupe ON jobs(dedupe_hash);
CREATE INDEX IF NOT EXISTS idx_jobs_company ON jobs(company_norm);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);

CREATE TABLE IF NOT EXISTS cv_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    format TEXT NOT NULL,
    extracted_text TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tailored_cvs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL,
    base_cv_id INTEGER NOT NULL,
    diff_json TEXT NOT NULL DEFAULT '{}',
    output_path TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InsertOutcome {
    Inserted(i64),
    /// Se fusionó con un aviso existente. `added_source` indica que el portal era nuevo.
    Merged { id: i64, added_source: Option<String> },
}

impl InsertOutcome {
    pub fn id(&self) -> i64 {
        match self {
            InsertOutcome::Inserted(id) => *id,
            InsertOutcome::Merged { id, .. } => *id,
        }
    }
}

pub struct Database {
    conn: Connection,
}

impl Database {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(parent);
            }
        }
        let conn = Connection::open(path)?;
        let db = Self { conn };
        db.init()?;
        Ok(db)
    }

    pub fn open_in_memory() -> rusqlite::Result<Self> {
        let conn = Connection::open_in_memory()?;
        let db = Self { conn };
        db.init()?;
        Ok(db)
    }

    fn init(&self) -> rusqlite::Result<()> {
        // La GUI y el hilo del barrido usan conexiones distintas al mismo archivo:
        // esperamos hasta 5 s si la otra conexión tiene tomado el lock de escritura.
        self.conn
            .busy_timeout(std::time::Duration::from_millis(5000))?;
        self.conn.execute_batch(SCHEMA)?;
        let _ = self.conn.pragma_update(None, "journal_mode", "WAL");
        Ok(())
    }

    fn row_to_job(row: &rusqlite::Row<'_>) -> rusqlite::Result<Job> {
        let pros: String = row.get("ai_pros")?;
        let gaps: String = row.get("ai_gaps")?;
        let seen: String = row.get("also_seen_on")?;
        let vm: Option<String> = row.get("verified_modality")?;
        let status: String = row.get("status")?;
        Ok(Job {
            id: row.get("id")?,
            source: row.get("source")?,
            external_id: row.get("external_id")?,
            url: row.get("url")?,
            title: row.get("title")?,
            company: row.get("company")?,
            location: row.get("location")?,
            portal_modality: row.get("portal_modality")?,
            verified_modality: vm.as_deref().and_then(VerifiedModality::parse),
            remote_evidence: row.get("remote_evidence")?,
            remote_notes: row.get("remote_notes")?,
            salary_raw: row.get("salary_raw")?,
            description: row.get("description")?,
            published_at: row.get("published_at")?,
            scraped_at: row.get("scraped_at")?,
            match_score: row.get("match_score")?,
            ai_summary: row.get("ai_summary")?,
            ai_pros: serde_json::from_str(&pros).unwrap_or_default(),
            ai_gaps: serde_json::from_str(&gaps).unwrap_or_default(),
            draft_message: row.get("draft_message")?,
            llm_model_used: row.get("llm_model_used")?,
            status: JobStatus::parse(&status),
            eval_status: row.get("eval_status")?,
            eval_error: row.get("eval_error")?,
            also_seen_on: serde_json::from_str(&seen).unwrap_or_default(),
        })
    }

    /// Inserta un aviso o lo fusiona con un duplicado existente (mismo portal o entre portales).
    pub fn insert_or_merge(&mut self, job: &ScrapedJob) -> rusqlite::Result<InsertOutcome> {
        let title = job.title.trim().to_string();
        let company = job.company.trim().to_string();
        let location = job.location.trim().to_string();
        let title_norm = normalize_text(&title);
        let company_norm = normalize_company(&company);
        let city_norm = city_of(&location);
        let hash = dedupe_hash(&title, &company, &location);

        // 1) Mismo (source, external_id): actualización.
        let same_ext: Option<i64> = self
            .conn
            .query_row(
                "SELECT id FROM jobs WHERE source = ?1 AND external_id = ?2",
                params![job.source, job.external_id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = same_ext {
            self.merge_fields(id, job)?;
            return Ok(InsertOutcome::Merged { id, added_source: None });
        }

        // 2) Candidatos por hash, empresa o título+ciudad.
        let existing = self.find_duplicate(job, &hash, &title_norm, &company_norm, &city_norm)?;
        if let Some((id, existing_source, mut seen)) = existing {
            let added_source = if existing_source != job.source && !seen.iter().any(|s| s == &job.source) {
                seen.push(job.source.clone());
                self.conn.execute(
                    "UPDATE jobs SET also_seen_on = ?1 WHERE id = ?2",
                    params![serde_json::to_string(&seen).unwrap_or_else(|_| "[]".into()), id],
                )?;
                Some(job.source.clone())
            } else {
                None
            };
            self.merge_fields(id, job)?;
            return Ok(InsertOutcome::Merged { id, added_source });
        }

        // 3) Inserción nueva.
        let now = now_local_iso();
        self.conn.execute(
            "INSERT INTO jobs (source, external_id, url, title, company, location, portal_modality,
                salary_raw, description, published_at, scraped_at, status, eval_status,
                dedupe_hash, title_norm, company_norm, city_norm)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'new', 'pending_eval', ?12, ?13, ?14, ?15)",
            params![
                job.source,
                job.external_id,
                job.url,
                title,
                company,
                location,
                job.portal_modality,
                job.salary_raw,
                job.description,
                job.published_at,
                now,
                hash,
                title_norm,
                company_norm,
                city_norm,
            ],
        )?;
        Ok(InsertOutcome::Inserted(self.conn.last_insert_rowid()))
    }

    fn find_duplicate(
        &self,
        job: &ScrapedJob,
        hash: &str,
        title_norm: &str,
        company_norm: &str,
        city_norm: &str,
    ) -> rusqlite::Result<Option<(i64, String, Vec<String>)>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, source, title, company, location, also_seen_on FROM jobs
             WHERE dedupe_hash = ?1
                OR (company_norm <> '' AND company_norm = ?2)
                OR (title_norm = ?3 AND city_norm = ?4)
             ORDER BY id ASC LIMIT 60",
        )?;
        let rows = stmt.query_map(params![hash, company_norm, title_norm, city_norm], |r| {
            let seen: String = r.get(5)?;
            Ok((
                DedupeRecord {
                    id: r.get(0)?,
                    title: r.get(2)?,
                    company: r.get(3)?,
                    location: r.get(4)?,
                },
                r.get::<_, String>(1)?,
                serde_json::from_str::<Vec<String>>(&seen).unwrap_or_default(),
            ))
        })?;
        for row in rows {
            let (rec, source, seen) = row?;
            if is_duplicate(
                &rec.title, &rec.company, &rec.location, &job.title, &job.company, &job.location,
            ) {
                return Ok(Some((rec.id, source, seen)));
            }
        }
        Ok(None)
    }

    /// Completa campos vacíos y conserva la descripción más rica.
    fn merge_fields(&self, id: i64, job: &ScrapedJob) -> rusqlite::Result<()> {
        let current: Option<(String, String, String, String, Option<String>, Option<String>, Option<String>, Option<String>)> = self
            .conn
            .query_row(
                "SELECT url, company, location, description, portal_modality, salary_raw, published_at, verified_modality FROM jobs WHERE id = ?1",
                params![id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                },
            )
            .optional()?;
        let Some((url, company, location, description, pmod, salary, published, verified)) = current else {
            return Ok(());
        };
        let new_url = if url.trim().is_empty() { job.url.as_str() } else { url.as_str() };
        let new_company = if company.trim().is_empty() { job.company.trim() } else { company.as_str() };
        let new_location = if location.trim().is_empty() { job.location.trim() } else { location.as_str() };
        let new_desc = if job.description.len() > description.len() { job.description.as_str() } else { description.as_str() };
        let new_pmod = pmod.or_else(|| job.portal_modality.clone().filter(|s| !s.trim().is_empty()));
        let new_salary = salary.or_else(|| job.salary_raw.clone().filter(|s| !s.trim().is_empty()));
        let new_published = published.or_else(|| job.published_at.clone().filter(|s| !s.trim().is_empty()));

        // Si el registro existente aún no tiene modalidad verificada pero la descripción nueva es
        // más rica, el eval_status se mantiene para que el pipeline lo evalúe con el texto nuevo.
        let _ = verified;
        self.conn.execute(
            "UPDATE jobs SET url = ?1, company = ?2, location = ?3, description = ?4,
                portal_modality = ?5, salary_raw = ?6, published_at = ?7,
                title_norm = ?8, company_norm = ?9, city_norm = ?10
             WHERE id = ?11",
            params![
                new_url,
                new_company,
                new_location,
                new_desc,
                new_pmod,
                new_salary,
                new_published,
                normalize_text(&job.title),
                normalize_company(new_company),
                city_of(new_location),
                id
            ],
        )?;
        Ok(())
    }

    pub fn all_jobs(&self) -> rusqlite::Result<Vec<Job>> {
        let mut stmt = self.conn.prepare("SELECT * FROM jobs ORDER BY id DESC")?;
        let rows = stmt.query_map([], Self::row_to_job)?;
        rows.collect()
    }

    pub fn get_job(&self, id: i64) -> rusqlite::Result<Option<Job>> {
        self.conn
            .query_row("SELECT * FROM jobs WHERE id = ?1", params![id], Self::row_to_job)
            .optional()
    }

    /// Avisos pendientes de evaluación (nuevos, `pending_eval` o con error previo).
    pub fn pending_jobs(&self) -> rusqlite::Result<Vec<Job>> {
        let mut stmt = self
            .conn
            .prepare("SELECT * FROM jobs WHERE eval_status <> 'evaluated' ORDER BY id ASC")?;
        let rows = stmt.query_map([], Self::row_to_job)?;
        rows.collect()
    }

    /// Guarda el resultado de la evaluación IA + verificación de modalidad.
    #[allow(clippy::too_many_arguments)]
    pub fn save_evaluation(
        &mut self,
        id: i64,
        eval: &AiEvaluation,
        verified: VerifiedModality,
        evidence: Option<&str>,
        notes: Option<&str>,
        score: i64,
        model_used: &str,
    ) -> rusqlite::Result<()> {
        self.conn.execute(
            "UPDATE jobs SET verified_modality = ?1, remote_evidence = ?2, remote_notes = ?3,
                match_score = ?4, ai_summary = ?5, ai_pros = ?6, ai_gaps = ?7, draft_message = ?8,
                llm_model_used = ?9, eval_status = 'evaluated', eval_error = NULL
             WHERE id = ?10",
            params![
                verified.as_str(),
                evidence,
                notes,
                score.clamp(0, 100),
                eval.summary,
                serde_json::to_string(&eval.pros).unwrap_or_else(|_| "[]".into()),
                serde_json::to_string(&eval.gaps).unwrap_or_else(|_| "[]".into()),
                eval.draft_message,
                model_used,
                id,
            ],
        )?;
        Ok(())
    }

    /// Registra una evaluación fallida: el aviso queda `pending_eval` con la mejor
    /// clasificación heurística disponible para no perder información.
    pub fn save_failed_evaluation(
        &mut self,
        id: i64,
        verified: Option<VerifiedModality>,
        evidence: Option<&str>,
        notes: Option<&str>,
        error: &str,
    ) -> rusqlite::Result<()> {
        self.conn.execute(
            "UPDATE jobs SET verified_modality = COALESCE(?1, verified_modality),
                remote_evidence = COALESCE(?2, remote_evidence),
                remote_notes = COALESCE(?3, remote_notes),
                eval_status = 'pending_eval', eval_error = ?4
             WHERE id = ?5",
            params![
                verified.map(|v| v.as_str()),
                evidence,
                notes,
                error,
                id
            ],
        )?;
        Ok(())
    }

    pub fn set_status(&mut self, id: i64, status: JobStatus) -> rusqlite::Result<()> {
        self.conn.execute(
            "UPDATE jobs SET status = ?1 WHERE id = ?2",
            params![status.as_str(), id],
        )?;
        Ok(())
    }

    // ---------- CV ----------

    pub fn save_cv_profile(
        &mut self,
        name: &str,
        file_path: &str,
        format: &str,
        extracted_text: &str,
    ) -> rusqlite::Result<i64> {
        let now = now_local_iso();
        self.conn.execute(
            "INSERT INTO cv_profiles (name, file_path, format, extracted_text, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![name, file_path, format, extracted_text, now],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn list_cv_profiles(&self) -> rusqlite::Result<Vec<CvProfile>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, name, file_path, format, extracted_text, updated_at FROM cv_profiles ORDER BY id DESC")?;
        let rows = stmt.query_map([], |r| {
            Ok(CvProfile {
                id: r.get(0)?,
                name: r.get(1)?,
                file_path: r.get(2)?,
                format: r.get(3)?,
                extracted_text: r.get(4)?,
                updated_at: r.get(5)?,
            })
        })?;
        rows.collect()
    }

    pub fn get_cv_profile(&self, id: i64) -> rusqlite::Result<Option<CvProfile>> {
        self.conn
            .query_row(
                "SELECT id, name, file_path, format, extracted_text, updated_at FROM cv_profiles WHERE id = ?1",
                params![id],
                |r| {
                    Ok(CvProfile {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        file_path: r.get(2)?,
                        format: r.get(3)?,
                        extracted_text: r.get(4)?,
                        updated_at: r.get(5)?,
                    })
                },
            )
            .optional()
    }

    pub fn insert_tailored_cv(
        &mut self,
        job_id: i64,
        base_cv_id: i64,
        diff_json: &str,
        output_path: &str,
    ) -> rusqlite::Result<i64> {
        self.conn.execute(
            "INSERT INTO tailored_cvs (job_id, base_cv_id, diff_json, output_path, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![job_id, base_cv_id, diff_json, output_path, now_local_iso()],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn list_tailored_cvs(&self) -> rusqlite::Result<Vec<TailoredCv>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, job_id, base_cv_id, diff_json, output_path, created_at FROM tailored_cvs ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(TailoredCv {
                id: r.get(0)?,
                job_id: r.get(1)?,
                base_cv_id: r.get(2)?,
                diff_json: r.get(3)?,
                output_path: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?;
        rows.collect()
    }

    // ---------- ajustes ----------

    pub fn set_setting(&self, key: &str, value: &str) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn get_setting(&self, key: &str) -> rusqlite::Result<Option<String>> {
        self.conn
            .query_row("SELECT value FROM settings WHERE key = ?1", params![key], |r| r.get(0))
            .optional()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(source: &str, ext: &str, title: &str) -> ScrapedJob {
        ScrapedJob {
            source: source.into(),
            external_id: ext.into(),
            url: format!("https://example.com/{ext}"),
            title: title.into(),
            company: "Forum Servicios Financieros S.A.".into(),
            location: "Las Condes, Región Metropolitana".into(),
            portal_modality: Some("Híbrido".into()),
            salary_raw: Some("$ 1.800.000 (Mensual)".into()),
            description: "Descripción de prueba con 100% remoto.".into(),
            published_at: Some("2026-12-17".into()),
        }
    }

    #[test]
    fn dedupe_entre_portales_y_estado() {
        let mut db = Database::open_in_memory().unwrap();
        let a = db.insert_or_merge(&sample("computrabajo", "1", "Analista Programador")).unwrap();
        assert!(matches!(a, InsertOutcome::Inserted(_)));
        let b = db
            .insert_or_merge(&sample("chiletrabajos", "abc", "Analista Programador"))
            .unwrap();
        match b {
            InsertOutcome::Merged { id, added_source } => {
                assert_eq!(id, a.id());
                assert_eq!(added_source.as_deref(), Some("chiletrabajos"));
            }
            _ => panic!("debía fusionarse"),
        }
        // Re-scrapear el mismo portal no duplica.
        let c = db.insert_or_merge(&sample("computrabajo", "1", "Analista Programador")).unwrap();
        assert_eq!(c, InsertOutcome::Merged { id: a.id(), added_source: None });

        let jobs = db.all_jobs().unwrap();
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].also_seen_on, vec!["chiletrabajos".to_string()]);
        assert_eq!(jobs[0].eval_status, "pending_eval");

        // Estado de usuario.
        db.set_status(a.id(), JobStatus::Saved).unwrap();
        assert_eq!(db.get_job(a.id()).unwrap().unwrap().status, JobStatus::Saved);
    }

    #[test]
    fn evaluacion_y_pendientes() {
        let mut db = Database::open_in_memory().unwrap();
        let out = db.insert_or_merge(&sample("computrabajo", "1", "Analista Programador")).unwrap();
        let id = out.id();
        assert_eq!(db.pending_jobs().unwrap().len(), 1);
        let eval = AiEvaluation {
            verified_modality: VerifiedModality::RealRemote,
            remote_evidence: "100% remoto".into(),
            remote_scope: "Chile".into(),
            match_score: 87,
            summary: "Buen match".into(),
            pros: vec!["Rust".into()],
            gaps: vec!["Kubernetes".into()],
            missing_keywords: vec!["k8s".into()],
            draft_message: "Hola".into(),
        };
        db.save_evaluation(id, &eval, VerifiedModality::RealRemote, Some("100% remoto"), Some("Chile"), 90, "mock-ai")
            .unwrap();
        let job = db.get_job(id).unwrap().unwrap();
        assert_eq!(job.eval_status, "evaluated");
        assert_eq!(job.match_score, Some(90));
        assert_eq!(job.verified_modality, Some(VerifiedModality::RealRemote));
        assert_eq!(job.ai_pros, vec!["Rust".to_string()]);
        assert_eq!(job.llm_model_used.as_deref(), Some("mock-ai"));
        assert!(db.pending_jobs().unwrap().is_empty());

        let out2 = db.insert_or_merge(&sample("computrabajo", "2", "Otro cargo distinto")).unwrap();
        db.save_failed_evaluation(out2.id(), Some(VerifiedModality::Unclear), None, None, "timeout")
            .unwrap();
        let j2 = db.get_job(out2.id()).unwrap().unwrap();
        assert_eq!(j2.eval_status, "pending_eval");
        assert_eq!(j2.eval_error.as_deref(), Some("timeout"));
    }

    #[test]
    fn cv_profiles_y_tailored() {
        let mut db = Database::open_in_memory().unwrap();
        let cv_id = db.save_cv_profile("Base", "cv.docx", "docx", "texto").unwrap();
        assert_eq!(db.list_cv_profiles().unwrap().len(), 1);
        assert_eq!(db.get_cv_profile(cv_id).unwrap().unwrap().format, "docx");
        let t = db.insert_tailored_cv(1, cv_id, "{}", "CV_Empresa_20260101.docx").unwrap();
        assert!(t > 0);
        assert_eq!(db.list_tailored_cvs().unwrap()[0].output_path, "CV_Empresa_20260101.docx");
        db.set_setting("filters", "{}").unwrap();
        assert_eq!(db.get_setting("filters").unwrap().as_deref(), Some("{}"));
    }
}
