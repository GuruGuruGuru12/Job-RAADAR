//! Interfaz gráfica (egui/eframe) de cl-job-radar: tres pestañas
//! (búsqueda y filtros, ofertas con análisis IA, gestor/adaptador de CV).

mod cv_tab;
mod jobs_tab;
mod search_tab;
mod theme;

use crate::cli::Cli;
use crate::orchestrator::{ScanEvent, ScanSummary};
use cl_job_radar_core::cv::{CvDocument, CvProposal};
use cl_job_radar_core::db::Database;
use cl_job_radar_core::llm::LlmConfig;
use cl_job_radar_core::models::*;
use cl_job_radar_scrapers::PORTALS;
use eframe::egui::{self, Color32, RichText};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tab {
    Search,
    Jobs,
    Cv,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortKey {
    Score,
    Title,
    Company,
    Date,
    Portal,
    Modality,
    Status,
}

/// Estado completo de la aplicación de escritorio.
pub struct App {
    // Configuración
    db_path: PathBuf,
    llm_cfg: LlmConfig,
    api_key_text: String,
    mock_scrape: bool,
    db: Database,
    tab: Tab,

    // Pestaña 1: búsqueda y filtros
    filters: SearchFilters,
    kw_text: String,
    include_text: String,
    exclude_text: String,
    blacklist_text: String,
    min_salary_text: String,
    location_text: String,
    portal_enabled: Vec<bool>,
    filters_error: Option<String>,
    scanning: bool,
    stage: String,
    progress_done: usize,
    progress_total: usize,
    scan_log: VecDeque<String>,
    scan_rx: Option<Receiver<ScanEvent>>,
    last_summary: Option<ScanSummary>,

    // Pestaña 2: ofertas
    jobs: Vec<Job>,
    selected_job_id: Option<i64>,
    sort_key: SortKey,
    sort_asc: bool,

    // Pestaña 3: CV
    cv_doc: Option<CvDocument>,
    cv_base_id: Option<i64>,
    cv_profiles: Vec<CvProfile>,
    cv_job_id: Option<i64>,
    proposal: Option<CvProposal>,
    cv_para_indices: Vec<usize>,
    cv_para_texts: Vec<String>,
    cv_body_text: String,
    tailoring: bool,
    cv_rx: Option<Receiver<Result<CvProposal, String>>>,
    cv_message: Option<(String, bool)>,
    cv_export_message: Option<(String, bool)>,
    output_dir_text: String,
    tailored: Vec<TailoredCv>,
}

pub fn run_gui(cli: Cli, db: Database) -> anyhow::Result<()> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1340.0, 870.0])
            .with_min_inner_size([1000.0, 680.0])
            .with_app_id("cl-job-radar"),
        ..Default::default()
    };
    eframe::run_native(
        "cl-job-radar",
        options,
        Box::new(move |cc| Ok(Box::new(App::new(cc, cli, db)))),
    )
    .map_err(|e| anyhow::anyhow!("no se pudo iniciar la interfaz gráfica: {e}"))
}

fn default_output_dir(db_path: &Path) -> String {
    let base = db_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("cvs_adaptados").display().to_string()
}

impl App {
    pub fn new(cc: &eframe::CreationContext<'_>, cli: Cli, db: Database) -> Self {
        theme::install_style(&cc.egui_ctx);

        // Filtros persistidos en la tabla `settings`.
        let saved: Option<SearchFilters> = db
            .get_setting("filters")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<SearchFilters>(&s).ok());
        let had_saved = saved.is_some();
        let mut filters = saved.unwrap_or_default();
        if filters.max_per_portal == 0 {
            filters.max_per_portal = 12;
        }
        if filters.keywords.is_empty() {
            filters.keywords = vec!["programador".to_string()];
        }
        let portal_enabled: Vec<bool> = if !had_saved {
            vec![true; PORTALS.len()]
        } else {
            PORTALS
                .iter()
                .map(|p| filters.portals.iter().any(|id| id == p.id))
                .collect()
        };
        if !had_saved {
            filters.portals = PORTALS.iter().map(|p| p.id.to_string()).collect();
        }

        let kw_text = filters.keywords.join("\n");
        let include_text = filters.include_terms.join("\n");
        let exclude_text = filters.exclude_terms.join("\n");
        let blacklist_text = filters.blacklist_companies.join("\n");
        let min_salary_text = filters.min_salary.map(|v| v.to_string()).unwrap_or_default();
        let location_text = filters.location.clone().unwrap_or_default();
        let output_dir_text = default_output_dir(&cli.db);

        let jobs = db.all_jobs().unwrap_or_default();
        let cv_profiles = db.list_cv_profiles().unwrap_or_default();
        let tailored = db.list_tailored_cvs().unwrap_or_default();
        let selected_job_id = jobs.first().map(|j| j.id);

        let llm_cfg = cli.llm_config();
        // API key: prioridad > CLI > BD > vacío
        let saved_api_key = db.get_setting("llm_api_key").ok().flatten().unwrap_or_default();
        let api_key_text = if !saved_api_key.is_empty() {
            saved_api_key
        } else {
            llm_cfg.api_key.clone()
        };
        // Actualizar llm_cfg si hay una key guardada pero no se pasó por CLI
        let llm_cfg = if !api_key_text.is_empty() && llm_cfg.api_key.is_empty() {
            let mut cfg = llm_cfg.clone();
            cfg.api_key = api_key_text.clone();
            cfg
        } else {
            llm_cfg
        };
        let mut app = Self {
            db_path: cli.db.clone(),
            llm_cfg,
            api_key_text,
            mock_scrape: cli.mock_scrape,
            db,
            tab: Tab::Search,
            filters,
            kw_text,
            include_text,
            exclude_text,
            blacklist_text,
            min_salary_text,
            location_text,
            portal_enabled,
            filters_error: None,
            scanning: false,
            stage: String::new(),
            progress_done: 0,
            progress_total: 0,
            scan_log: VecDeque::new(),
            scan_rx: None,
            last_summary: None,
            jobs,
            selected_job_id,
            sort_key: SortKey::Score,
            sort_asc: false,
            cv_doc: None,
            cv_base_id: None,
            cv_profiles,
            cv_job_id: None,
            proposal: None,
            cv_para_indices: Vec::new(),
            cv_para_texts: Vec::new(),
            cv_body_text: String::new(),
            tailoring: false,
            cv_rx: None,
            cv_message: None,
            cv_export_message: None,
            output_dir_text,
            tailored,
        };
        if app.cv_job_id.is_none() {
            if let Some((id, _)) = app.cv_job_choices().into_iter().next() {
                app.cv_job_id = Some(id);
            }
        }
        app.push_log("[listo] cl-job-radar iniciado. Configura los filtros y pulsa «Ejecutar barrido».".to_string());
        if app.llm_cfg.mock {
            app.push_log("[ia] modo --mock-ai activo: no se llamará a FreeLLMAPI.".to_string());
        } else {
            app.push_log(format!(
                "[ia] FreeLLMAPI en {} · modelo {}",
                app.llm_cfg.base_url,
                if app.llm_cfg.model.trim().is_empty() { "auto" } else { app.llm_cfg.model.trim() }
            ));
        }
        app
    }

    fn push_log(&mut self, line: String) {
        self.scan_log.push_back(line);
        const MAX_LINES: usize = 800;
        while self.scan_log.len() > MAX_LINES {
            self.scan_log.pop_front();
        }
    }

    fn reload_jobs(&mut self) {
        match self.db.all_jobs() {
            Ok(jobs) => {
                self.jobs = jobs;
                if let Some(id) = self.selected_job_id {
                    if !self.jobs.iter().any(|j| j.id == id) {
                        self.selected_job_id = None;
                    }
                }
                if self.selected_job_id.is_none() {
                    let first = self
                        .visible_order()
                        .first()
                        .map(|&i| self.jobs[i].id)
                        .or_else(|| self.jobs.first().map(|j| j.id));
                    self.selected_job_id = first;
                }
                if self.cv_job_id.is_none() || !self.jobs.iter().any(|j| Some(j.id) == self.cv_job_id) {
                    self.cv_job_id = self.cv_job_choices().into_iter().next().map(|(id, _)| id);
                }
            }
            Err(e) => self.push_log(format!("[db] no se pudieron leer las ofertas: {e}")),
        }
    }

    fn reload_cv_profiles(&mut self) {
        self.cv_profiles = self.db.list_cv_profiles().unwrap_or_default();
    }

    fn reload_tailored(&mut self) {
        self.tailored = self.db.list_tailored_cvs().unwrap_or_default();
    }

    fn poll_scan(&mut self) {
        let Some(rx) = self.scan_rx.take() else {
            return;
        };
        let mut finished = false;
        loop {
            match rx.try_recv() {
                Ok(ScanEvent::Log(line)) => self.push_log(line),
                Ok(ScanEvent::Stage(stage)) => self.stage = stage,
                Ok(ScanEvent::Progress { done, total }) => {
                    self.progress_done = done;
                    self.progress_total = total;
                }
                Ok(ScanEvent::JobsChanged) => self.reload_jobs(),
                Ok(ScanEvent::Finished(summary)) => {
                    finished = true;
                    self.scanning = false;
                    self.stage = summary.headline();
                    self.last_summary = Some(summary);
                    self.reload_jobs();
                }
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => {
                    if self.scanning {
                        self.scanning = false;
                        self.push_log("[error] el hilo del barrido terminó de forma inesperada.".to_string());
                    }
                    finished = true;
                    break;
                }
            }
        }
        if !finished {
            self.scan_rx = Some(rx);
        }
    }

    fn poll_cv(&mut self) {
        let Some(rx) = self.cv_rx.take() else {
            return;
        };
        match rx.try_recv() {
            Ok(Ok(proposal)) => {
                self.tailoring = false;
                self.adopt_proposal(proposal);
                self.cv_export_message = None;
                self.cv_message = Some((
                    "Propuesta lista: revisa el diff, edita lo que quieras y guarda el CV.".to_string(),
                    false,
                ));
            }
            Ok(Err(e)) => {
                self.tailoring = false;
                self.cv_message = Some((format!("No se pudo adaptar el CV: {e}"), true));
            }
            Err(mpsc::TryRecvError::Empty) => {
                self.cv_rx = Some(rx);
            }
            Err(mpsc::TryRecvError::Disconnected) => {
                self.tailoring = false;
                self.cv_message = Some(("El hilo de adaptación terminó sin respuesta.".to_string(), true));
            }
        }
    }

    fn top_bar(&mut self, ctx: &egui::Context) {
        egui::TopBottomPanel::top("barra_superior").show(ctx, |ui| {
            ui.add_space(7.0);
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new("cl-job-radar")
                        .size(22.0)
                        .strong()
                        .color(theme::ACCENT),
                );
                ui.label(
                    RichText::new("ofertas en Chile · remoto verificado con evidencia")
                        .size(12.5)
                        .color(theme::TEXT_MUTED),
                );
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    let db_name = self
                        .db_path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_else(|| self.db_path.display().to_string());
                    theme::badge(ui, &format!("BD: {db_name}"), Color32::from_rgb(130, 150, 175));
                    if self.llm_cfg.mock {
                        theme::badge(ui, "IA: mock local", theme::WARNING);
                    } else {
                        let model = if self.llm_cfg.model.trim().is_empty() {
                            "auto"
                        } else {
                            self.llm_cfg.model.trim()
                        };
                        theme::badge(ui, &format!("IA: FreeLLMAPI · {model}"), theme::SUCCESS);
                    }
                    if self.mock_scrape {
                        theme::badge(ui, "scrape: mock", theme::WARNING);
                    }
                });
            });
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                let tabs = [
                    (Tab::Search, "1 · Búsqueda y filtros"),
                    (Tab::Jobs, "2 · Ofertas y análisis"),
                    (Tab::Cv, "3 · Gestor y adaptador de CV"),
                ];
                for (tab, label) in tabs {
                    ui.selectable_value(&mut self.tab, tab, RichText::new(label).size(14.0));
                }
                if self.scanning {
                    ui.add_space(10.0);
                    ui.spinner();
                    let txt = if self.stage.is_empty() { "Procesando…" } else { self.stage.as_str() };
                    ui.label(RichText::new(txt).size(12.5).color(theme::ACCENT));
                }
            });
            ui.add_space(6.0);
        });
    }
}

impl eframe::App for App {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.poll_scan();
        self.poll_cv();
        self.top_bar(ctx);
        egui::CentralPanel::default().show(ctx, |ui| match self.tab {
            Tab::Search => self.tab_search(ui),
            Tab::Jobs => self.tab_jobs(ui),
            Tab::Cv => self.tab_cv(ui),
        });
    }

    fn on_exit(&mut self, _gl: Option<&eframe::glow::Context>) {
        let filters = self.snapshot_filters();
        if let Ok(json) = serde_json::to_string(&filters) {
            let _ = self.db.set_setting("filters", &json);
        }
        if !self.api_key_text.is_empty() {
            let _ = self.db.set_setting("llm_api_key", &self.api_key_text);
        }
    }
}
