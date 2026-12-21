//! Orquestador del barrido: consulta los portales en paralelo (cada uno en su
//! propio hilo, con fallo aislado), aplica prefiltros, deduplica en SQLite y
//! evalúa las ofertas pendientes con FreeLLMAPI (o `--mock-ai`).
//!
//! La GUI y la CLI comparten este módulo. Los eventos se emiten por callback
//! para que la GUI muestre el progreso y el log en vivo sin bloquearse.

use cl_job_radar_core::db::{Database, InsertOutcome};
use cl_job_radar_core::evaluator::evaluate_and_store_job;
use cl_job_radar_core::llm::{LlmClient, LlmConfig};
use cl_job_radar_core::models::{ScrapedJob, SearchFilters, SearchQuery};
use cl_job_radar_core::scoring::prefilter;
use cl_job_radar_scrapers::{create_scraper, portal_info, PORTALS};
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Instant;

/// Configuración de un barrido (completa o solo reevaluación).
#[derive(Debug, Clone)]
pub struct ScanConfig {
    pub db_path: PathBuf,
    pub filters: SearchFilters,
    pub llm: LlmConfig,
    /// Usa los avisos de ejemplo locales en lugar de consultar los portales.
    pub mock_scrape: bool,
    /// Omite la fase de scraping y solo reevalúa ofertas pendientes.
    pub eval_only: bool,
}

/// Eventos que el orquestador envía a la interfaz.
#[derive(Debug, Clone)]
pub enum ScanEvent {
    /// Línea de log ya formateada (con hora).
    Log(String),
    /// Etapa actual legible.
    Stage(String),
    /// Progreso de la etapa actual.
    Progress { done: usize, total: usize },
    /// La base de datos cambió (ofertas nuevas / evaluadas): recargar la tabla.
    JobsChanged,
    /// Fin del barrido (siempre se emite, incluso si hubo errores por portal).
    Finished(ScanSummary),
}

/// Resumen de un barrido.
#[derive(Debug, Clone, Default)]
pub struct ScanSummary {
    pub portals_ok: usize,
    pub portals_failed: usize,
    pub scraped: usize,
    pub inserted: usize,
    pub merged: usize,
    pub filtered: usize,
    pub evaluated: usize,
    pub eval_failed: usize,
    pub errors: Vec<String>,
    pub duration_ms: u128,
    pub eval_only: bool,
}

impl ScanSummary {
    pub fn headline(&self) -> String {
        let what = if self.eval_only {
            "Reevaluación finalizada"
        } else {
            "Barrido finalizado"
        };
        if self.eval_only {
            format!(
                "{what} en {:.1} s · {} evaluadas · {} con error de IA",
                self.duration_ms as f64 / 1000.0,
                self.evaluated,
                self.eval_failed
            )
        } else {
            format!(
                "{what} en {:.1} s · {} portales OK · {} con error · {} avisos · {} nuevos · {} fusionados · {} filtrados · {} evaluadas · {} con error de IA",
                self.duration_ms as f64 / 1000.0,
                self.portals_ok,
                self.portals_failed,
                self.scraped,
                self.inserted,
                self.merged,
                self.filtered,
                self.evaluated,
                self.eval_failed
            )
        }
    }
}

fn short(s: &str, max: usize) -> String {
    let clean = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.chars().count() <= max {
        clean
    } else {
        let mut out: String = clean.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

fn log(emit: &mut dyn FnMut(ScanEvent), msg: impl Into<String>) {
    emit(ScanEvent::Log(format!(
        "[{}] {}",
        chrono::Local::now().format("%H:%M:%S"),
        msg.into()
    )));
}

/// Ingesta los avisos ya obtenidos de un portal: prefiltra e inserta/fusiona.
/// Devuelve `(insertados, fusionados, filtrados)`.
fn ingest_jobs(
    db: &mut Database,
    filters: &SearchFilters,
    emit: &mut dyn FnMut(ScanEvent),
    portal_name: &str,
    jobs: Vec<ScrapedJob>,
) -> (usize, usize, usize) {
    let mut inserted = 0usize;
    let mut merged = 0usize;
    let mut filtered = 0usize;
    let mut db_errors = 0usize;
    for job in jobs {
        match prefilter(&job, filters) {
            Err(reason) => {
                filtered += 1;
                if filtered <= 2 {
                    log(
                        emit,
                        format!("  · {portal_name}: descartado «{}» — {reason}", short(&job.title, 55)),
                    );
                }
            }
            Ok(()) => match db.insert_or_merge(&job) {
                Ok(InsertOutcome::Inserted(_)) => inserted += 1,
                Ok(InsertOutcome::Merged { .. }) => merged += 1,
                Err(e) => {
                    db_errors += 1;
                    if db_errors <= 2 {
                        log(
                            emit,
                            format!("  · {portal_name}: no se pudo guardar «{}»: {e}", short(&job.title, 45)),
                        );
                    }
                }
            },
        }
    }
    (inserted, merged, filtered)
}

struct PortalResult {
    id: String,
    res: Result<Vec<ScrapedJob>, String>,
    elapsed_ms: u128,
}

/// Ejecuta un barrido completo (o solo la reevaluación) y emite eventos.
pub fn run_scan(cfg: &ScanConfig, emit: &mut dyn FnMut(ScanEvent)) -> anyhow::Result<ScanSummary> {
    let started = Instant::now();
    let mut db = Database::open(&cfg.db_path).map_err(|e| {
        anyhow::anyhow!("no se pudo abrir la base {}: {e}", cfg.db_path.display())
    })?;
    let filters = &cfg.filters;
    let mut summary = ScanSummary {
        eval_only: cfg.eval_only,
        ..Default::default()
    };

    // ------------------------------------------------------------------
    // Fase 1: scraping (aislado por portal, hilos en paralelo)
    // ------------------------------------------------------------------
    if !cfg.eval_only {
        let portal_ids: Vec<String> = if filters.portals.is_empty() {
            PORTALS.iter().map(|p| p.id.to_string()).collect()
        } else {
            filters.portals.clone()
        };
        let total = portal_ids.len().max(1);
        let query = SearchQuery::from_filters(filters);

        if cfg.mock_scrape {
            log(
                emit,
                format!(
                    "[mock-scrape] avisos de ejemplo locales; no se consultan portales reales ({} portales seleccionados)",
                    portal_ids.len()
                ),
            );
        } else {
            let kws = if query.keywords.is_empty() {
                "(keyword por defecto de cada portal)".to_string()
            } else {
                query.keywords.join(", ")
            };
            log(
                emit,
                format!(
                    "Iniciando barrido en {} portales · keywords: {kws} · máx {} por portal/keyword",
                    portal_ids.len(),
                    query.max_results
                ),
            );
        }
        emit(ScanEvent::Stage("Buscando ofertas en los portales…".into()));
        emit(ScanEvent::Progress { done: 0, total });

        let mut done = 0usize;
        if cfg.mock_scrape {
            let samples = cl_job_radar_scrapers::mock::sample_jobs();
            for id in &portal_ids {
                let name = portal_info(id)
                    .map(|p| p.display_name)
                    .unwrap_or(id.as_str())
                    .to_string();
                let jobs: Vec<ScrapedJob> = samples.iter().filter(|j| &j.source == id).cloned().collect();
                let n = jobs.len();
                let (ins, mer, fil) = ingest_jobs(&mut db, filters, emit, &name, jobs);
                summary.scraped += n;
                summary.inserted += ins;
                summary.merged += mer;
                summary.filtered += fil;
                summary.portals_ok += 1;
                log(
                    emit,
                    format!("{name}: {n} avisos de ejemplo · {ins} nuevos · {mer} fusionados · {fil} filtrados"),
                );
                done += 1;
                emit(ScanEvent::JobsChanged);
                emit(ScanEvent::Progress { done, total });
                emit(ScanEvent::Stage(format!("Buscando en portales ({done}/{})…", portal_ids.len())));
            }
        } else {
            let (ptx, prx) = mpsc::channel::<PortalResult>();
            // `thread::scope` garantiza que todos los hilos terminen antes de salir;
            // cada portal se ejecuta en su propio hilo y un pánico o error queda aislado.
            std::thread::scope(|scope| {
                for id in &portal_ids {
                    let id = id.clone();
                    let query = query.clone();
                    let ptx = ptx.clone();
                    scope.spawn(move || {
                        let t0 = Instant::now();
                        let res = match create_scraper(&id) {
                            Ok(scraper) => scraper.search(&query).map_err(|e| e.to_string()),
                            Err(e) => Err(e.to_string()),
                        };
                        let _ = ptx.send(PortalResult {
                            id,
                            res,
                            elapsed_ms: t0.elapsed().as_millis(),
                        });
                    });
                }
                drop(ptx);
                for r in prx.iter() {
                    let name = portal_info(&r.id)
                        .map(|p| p.display_name)
                        .unwrap_or(r.id.as_str())
                        .to_string();
                    done += 1;
                    match r.res {
                        Ok(jobs) => {
                            let n = jobs.len();
                            let (ins, mer, fil) = ingest_jobs(&mut db, filters, emit, &name, jobs);
                            summary.scraped += n;
                            summary.inserted += ins;
                            summary.merged += mer;
                            summary.filtered += fil;
                            summary.portals_ok += 1;
                            log(
                                emit,
                                format!(
                                    "{name}: {n} avisos · {ins} nuevos · {mer} fusionados · {fil} filtrados · {} ms",
                                    r.elapsed_ms
                                ),
                            );
                        }
                        Err(err) => {
                            summary.portals_failed += 1;
                            summary.errors.push(format!("{name}: {err}"));
                            log(emit, format!("{name}: ERROR — {err}"));
                        }
                    }
                    emit(ScanEvent::JobsChanged);
                    emit(ScanEvent::Progress { done, total });
                    emit(ScanEvent::Stage(format!(
                        "Buscando en portales ({done}/{})…",
                        portal_ids.len()
                    )));
                }
            });
        }
    }

    // ------------------------------------------------------------------
    // Fase 2: evaluación IA de las ofertas pendientes (fallo → pending_eval)
    // ------------------------------------------------------------------
    let pending = db
        .pending_jobs()
        .map_err(|e| anyhow::anyhow!("no se pudieron leer las ofertas pendientes: {e}"))?;
    let total_eval = pending.len();
    if total_eval == 0 {
        log(emit, "No hay ofertas pendientes de evaluación.");
    } else {
        let client = LlmClient::new(cfg.llm.clone())
            .map_err(|e| anyhow::anyhow!("no se pudo crear el cliente IA: {e}"))?;
        let mode = if cfg.llm.mock {
            "mock local (--mock-ai)".to_string()
        } else {
            format!(
                "FreeLLMAPI {} · modelo {}",
                cfg.llm.base_url,
                if cfg.llm.model.trim().is_empty() { "auto" } else { cfg.llm.model.trim() }
            )
        };
        log(emit, format!("Evaluando {total_eval} ofertas pendientes con {mode}"));
        emit(ScanEvent::Stage(format!("Evaluando ofertas con IA (0/{total_eval})…")));
        emit(ScanEvent::Progress { done: 0, total: total_eval });
        let mut done = 0usize;
        for job in pending {
            let report = evaluate_and_store_job(&mut db, &job, filters, &client);
            done += 1;
            if report.evaluated {
                summary.evaluated += 1;
                let score_txt = report
                    .score
                    .map(|s| format!("{s}/100"))
                    .unwrap_or_else(|| "sin score".to_string());
                let model = report.model_used.as_deref().unwrap_or("?");
                log(
                    emit,
                    format!(
                        "  [{done}/{total_eval}] «{}» -> {} · {score_txt} · {model}",
                        short(&job.title, 58),
                        report.modality.badge()
                    ),
                );
                if let Some(w) = &report.warning {
                    log(emit, format!("     · Aviso: {w}"));
                }
            } else {
                summary.eval_failed += 1;
                let err = report
                    .error
                    .clone()
                    .unwrap_or_else(|| "error desconocido".to_string());
                summary.errors.push(format!("IA «{}»: {err}", short(&job.title, 36)));
                log(
                    emit,
                    format!(
                        "  [{done}/{total_eval}] «{}» -> ERROR IA: {err} (queda pending_eval; modalidad heurística: {})",
                        short(&job.title, 58),
                        report.modality.badge()
                    ),
                );
            }
            emit(ScanEvent::Progress { done, total: total_eval });
            emit(ScanEvent::Stage(format!("Evaluando ofertas con IA ({done}/{total_eval})…")));
            if done % 5 == 0 || done == total_eval {
                emit(ScanEvent::JobsChanged);
            }
        }
    }

    emit(ScanEvent::JobsChanged);
    summary.duration_ms = started.elapsed().as_millis();
    log(emit, summary.headline());
    emit(ScanEvent::Finished(summary.clone()));
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use cl_job_radar_core::llm::LlmConfig;
    use cl_job_radar_core::models::{JobStatus, ModalityFilter, VerifiedModality};

    fn temp_db(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cljr_app_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join(name);
        let _ = std::fs::remove_file(&path);
        path
    }

    #[test]
    fn barrido_mock_inserta_evalua_y_no_duplica() {
        let db_path = temp_db("mock_scan.db");
        let mut cfg = ScanConfig {
            db_path: db_path.clone(),
            filters: SearchFilters::default(),
            llm: LlmConfig::default().with_mock(true),
            mock_scrape: true,
            eval_only: false,
        };
        cfg.filters.modality = ModalityFilter::All;

        let mut events: Vec<ScanEvent> = Vec::new();
        let summary = run_scan(&cfg, &mut |ev| events.push(ev)).unwrap();
        assert_eq!(summary.portals_ok, 10);
        assert_eq!(summary.portals_failed, 0);
        assert_eq!(summary.scraped, 8, "avisos de ejemplo");
        assert_eq!(summary.inserted, 8);
        assert_eq!(summary.merged, 0);
        assert_eq!(summary.evaluated, 8, "{:?}", summary.errors);
        assert_eq!(summary.eval_failed, 0);
        assert!(events.iter().any(|e| matches!(e, ScanEvent::Finished(_))));
        assert!(events.iter().any(|e| matches!(e, ScanEvent::JobsChanged)));

        // Segundo barrido con los mismos datos: todo se fusiona, nada se duplica
        // y no quedan pendientes por evaluar.
        let summary2 = run_scan(&cfg, &mut |_| {}).unwrap();
        assert_eq!(summary2.inserted, 0);
        assert_eq!(summary2.merged, 8);
        assert_eq!(summary2.evaluated, 0);

        let db = Database::open(&db_path).unwrap();
        let jobs = db.all_jobs().unwrap();
        assert_eq!(jobs.len(), 8);
        assert!(jobs.iter().all(|j| j.eval_status == "evaluated"));
        assert_eq!(jobs.iter().filter(|j| j.status == JobStatus::New).count(), 8);

        // Modalidades variadas tras la evaluación mock (evidencia textual literal).
        let real = jobs.iter().find(|j| j.source == "getonbrd").unwrap();
        assert_eq!(real.verified_modality, Some(VerifiedModality::RealRemote));
        assert!(real.remote_evidence.as_deref().unwrap_or("").to_lowercase().contains("100% remoto"));
        let fake = jobs.iter().find(|j| j.source == "computrabajo").unwrap();
        assert_eq!(fake.verified_modality, Some(VerifiedModality::FakeRemote));
        let hybrid = jobs.iter().find(|j| j.source == "bne").unwrap();
        assert_eq!(hybrid.verified_modality, Some(VerifiedModality::Hybrid));
        let onsite = jobs.iter().find(|j| j.source == "chiletrabajos").unwrap();
        assert_eq!(onsite.verified_modality, Some(VerifiedModality::Onsite));

        // Prefiltro: excluir por término descarta antes de insertar.
        let db_path3 = temp_db("mock_scan_filter.db");
        let mut cfg3 = ScanConfig {
            db_path: db_path3.clone(),
            filters: SearchFilters::default(),
            llm: LlmConfig::default().with_mock(true),
            mock_scrape: true,
            eval_only: false,
        };
        cfg3.filters.exclude_terms = vec!["django".into()];
        cfg3.filters.blacklist_companies = vec!["BairesDev".into()];
        let s3 = run_scan(&cfg3, &mut |_| {}).unwrap();
        assert!(s3.filtered >= 1, "debe filtrar BairesDev/Django: {s3:?}");
        assert_eq!(s3.inserted + s3.filtered, s3.scraped);
        let _ = std::fs::remove_file(&db_path3);
        let _ = std::fs::remove_file(&db_path);
    }

    #[test]
    fn ia_caida_no_detiene_y_queda_pending() {
        let db_path = temp_db("ia_caida.db");
        let mut llm = LlmConfig::default();
        llm.base_url = "http://127.0.0.1:1/v1".into();
        llm.max_retries = 0;
        llm.timeout_secs = 2;
        let cfg = ScanConfig {
            db_path: db_path.clone(),
            filters: SearchFilters::default(),
            llm,
            mock_scrape: true,
            eval_only: false,
        };
        let summary = run_scan(&cfg, &mut |_| {}).unwrap();
        assert_eq!(summary.evaluated, 0);
        assert_eq!(summary.eval_failed, 8);
        assert!(summary.errors.iter().any(|e| e.starts_with("IA «")));
        let db = Database::open(&db_path).unwrap();
        let jobs = db.all_jobs().unwrap();
        assert_eq!(jobs.len(), 8);
        assert!(jobs.iter().all(|j| j.eval_status == "pending_eval"));
        // La heurística dejó modalidad y evidencia como red de seguridad.
        let fake = jobs.iter().find(|j| j.source == "computrabajo").unwrap();
        assert_eq!(fake.verified_modality, Some(VerifiedModality::FakeRemote));
        assert_eq!(db.pending_jobs().unwrap().len(), 8);

        // Reevaluación con mock: solo evalúa, no vuelve a scrapear.
        let mut cfg2 = cfg.clone();
        cfg2.llm = LlmConfig::default().with_mock(true);
        cfg2.eval_only = true;
        let s2 = run_scan(&cfg2, &mut |_| {}).unwrap();
        assert_eq!(s2.portals_ok, 0);
        assert_eq!(s2.inserted, 0);
        assert_eq!(s2.evaluated, 8, "{:?}", s2.errors);
        assert_eq!(Database::open(&db_path).unwrap().pending_jobs().unwrap().len(), 0);
        let _ = std::fs::remove_file(&db_path);
    }
}
