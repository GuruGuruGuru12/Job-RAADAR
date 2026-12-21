//! Pestaña 1: búsqueda, filtros, modalidad estricta, portales y barrido en vivo.

use super::{theme, App};
use crate::orchestrator::{run_scan, ScanConfig, ScanEvent, ScanSummary};
use cl_job_radar_core::models::{ModalityFilter, SearchFilters};
use cl_job_radar_scrapers::PORTALS;
use eframe::egui::{self, Color32, RichText};
use std::sync::mpsc;

fn parse_min_salary(raw: &str) -> Result<Option<u64>, String> {
    let t = raw.trim();
    if t.is_empty() {
        return Ok(None);
    }
    if t.chars()
        .any(|c| !(c.is_ascii_digit() || matches!(c, '.' | ',' | ' ' | '$' | '\t')))
    {
        return Err(format!(
            "Sueldo mínimo inválido: «{t}». Usa solo números, por ejemplo 1200000."
        ));
    }
    let digits: String = t.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return Err("Sueldo mínimo inválido: no contiene dígitos.".to_string());
    }
    digits
        .parse::<u64>()
        .map(Some)
        .map_err(|_| format!("Sueldo mínimo fuera de rango: «{t}»"))
}

fn log_color(line: &str) -> Color32 {
    let low = line.to_lowercase();
    if low.contains("error") || low.contains("falló") || low.contains("fatal") {
        Color32::from_rgb(238, 140, 130)
    } else if low.contains("aviso")
        || low.contains("descartado")
        || low.contains("[mock")
        || low.contains("pendiente")
    {
        Color32::from_rgb(226, 190, 110)
    } else if low.contains("finalizado") || low.contains("listo") || low.contains("[ia]") {
        theme::ACCENT
    } else {
        theme::TEXT_SOFT
    }
}

impl App {
    /// Instantánea tolerante de los filtros tal como están en la UI (sin validar).
    pub(super) fn snapshot_filters(&self) -> SearchFilters {
        let mut f = self.filters.clone();
        f.keywords = SearchFilters::split_terms(&self.kw_text);
        f.include_terms = SearchFilters::split_terms(&self.include_text);
        f.exclude_terms = SearchFilters::split_terms(&self.exclude_text);
        f.blacklist_companies = SearchFilters::split_terms(&self.blacklist_text);
        f.min_salary = parse_min_salary(&self.min_salary_text).ok().flatten();
        let loc = self.location_text.trim();
        f.location = if loc.is_empty() {
            None
        } else {
            Some(loc.to_string())
        };
        f.portals = PORTALS
            .iter()
            .enumerate()
            .filter(|(i, p)| p.needs_browser == false || *i < PORTALS.len())
            .filter(|(i, _)| self.portal_enabled.get(*i).copied().unwrap_or(false))
            .map(|(_, p)| p.id.to_string())
            .collect();
        f.max_per_portal = self.filters.max_per_portal.clamp(1, 50);
        f
    }

    /// Valida los campos de la pestaña 1 y devuelve los filtros listos para el barrido.
    fn build_filters_from_ui(&mut self) -> Result<SearchFilters, String> {
        let mut f = self.snapshot_filters();
        if f.keywords.is_empty() {
            return Err("Agrega al menos una palabra clave (una por línea o separadas por coma).".to_string());
        }
        if f.portals.is_empty() {
            return Err("Selecciona al menos un portal para el barrido.".to_string());
        }
        f.min_salary = parse_min_salary(&self.min_salary_text)?;
        Ok(f)
    }

    pub(super) fn start_scan(&mut self, ctx: &egui::Context, eval_only: bool) {
        if self.scanning {
            return;
        }
        let filters = if eval_only {
            self.snapshot_filters()
        } else {
            match self.build_filters_from_ui() {
                Ok(f) => f,
                Err(e) => {
                    self.filters_error = Some(e);
                    return;
                }
            }
        };
        self.filters_error = None;
        self.filters = filters.clone();
        if let Ok(json) = serde_json::to_string(&filters) {
            let _ = self.db.set_setting("filters", &json);
        }
        let cfg = ScanConfig {
            db_path: self.db_path.clone(),
            filters,
            llm: self.llm_cfg.clone(),
            mock_scrape: self.mock_scrape && !eval_only,
            eval_only,
        };
        let (tx, rx) = mpsc::channel();
        self.scan_rx = Some(rx);
        self.scanning = true;
        self.progress_done = 0;
        self.progress_total = 0;
        self.stage = if eval_only {
            "Reevaluando ofertas pendientes…".to_string()
        } else {
            "Preparando barrido…".to_string()
        };
        self.push_log(format!(
            "── {} ──",
            if eval_only {
                "Reevaluación de ofertas pendientes"
            } else {
                "Nuevo barrido"
            }
        ));
        let ctx2 = ctx.clone();
        std::thread::spawn(move || {
            let mut emit = |ev: ScanEvent| {
                let _ = tx.send(ev);
                ctx2.request_repaint();
            };
            if let Err(e) = run_scan(&cfg, &mut emit) {
                emit(ScanEvent::Log(format!("[error] {e:#}")));
                emit(ScanEvent::Finished(ScanSummary::default()));
            }
        });
    }

    pub(super) fn tab_search(&mut self, ui: &mut egui::Ui) {
        egui::ScrollArea::vertical()
            .id_salt("tab_search_scroll")
            .auto_shrink([false, false])
            .show(ui, |ui| {
                ui.add_space(4.0);
                ui.label(RichText::new("Búsqueda y filtros").heading().strong());
                ui.label(
                    RichText::new(
                        "Define qué buscar y con qué reglas. Cada portal se consulta en paralelo y falla de forma aislada; las ofertas se deduplican y evalúan con IA.",
                    )
                    .size(12.5)
                    .color(theme::TEXT_MUTED),
                );
                ui.add_space(8.0);

                // ---------- Filtros principales ----------
                theme::section_title(ui, "Criterios de búsqueda");
                egui::Grid::new("grid_filtros")
                    .num_columns(2)
                    .spacing([16.0, 9.0])
                    .show(ui, |ui| {
                        ui.label(RichText::new("Palabras clave").strong());
                        ui.vertical(|ui| {
                            ui.add(
                                egui::TextEdit::multiline(&mut self.kw_text)
                                    .desired_rows(2)
                                    .desired_width(f32::INFINITY)
                                    .hint_text("programador, desarrollador backend"),
                            );
                            ui.label(
                                RichText::new("Una por línea o separadas por coma. Se busca cada término en cada portal.")
                                    .size(11.0)
                                    .color(theme::TEXT_MUTED),
                            );
                        });
                        ui.end_row();

                        ui.label("Términos de inclusión");
                        ui.vertical(|ui| {
                            ui.add(
                                egui::TextEdit::multiline(&mut self.include_text)
                                    .desired_rows(2)
                                    .desired_width(f32::INFINITY)
                                    .hint_text("opcional: el aviso debe contener al menos uno (ej: rust, python)"),
                            );
                        });
                        ui.end_row();

                        ui.label("Términos de exclusión");
                        ui.vertical(|ui| {
                            ui.add(
                                egui::TextEdit::multiline(&mut self.exclude_text)
                                    .desired_rows(2)
                                    .desired_width(f32::INFINITY)
                                    .hint_text("opcional: si aparecen en título o descripción, se descarta (ej: ventas, call center)"),
                            );
                        });
                        ui.end_row();

                        ui.label("Empresas en blacklist");
                        ui.vertical(|ui| {
                            ui.add(
                                egui::TextEdit::multiline(&mut self.blacklist_text)
                                    .desired_rows(2)
                                    .desired_width(f32::INFINITY)
                                    .hint_text("opcional: una por línea o separadas por coma"),
                            );
                        });
                        ui.end_row();

                        ui.label("Sueldo mínimo (CLP/mes)");
                        ui.vertical(|ui| {
                            ui.add(
                                egui::TextEdit::singleline(&mut self.min_salary_text)
                                    .desired_width(220.0)
                                    .hint_text("opcional, ej: 1200000"),
                            );
                            ui.label(
                                RichText::new("Si el aviso no informa sueldo, no se descarta.")
                                    .size(11.0)
                                    .color(theme::TEXT_MUTED),
                            );
                        });
                        ui.end_row();

                        ui.label("Ubicación");
                        ui.vertical(|ui| {
                            ui.add(
                                egui::TextEdit::singleline(&mut self.location_text)
                                    .desired_width(360.0)
                                    .hint_text("opcional, ej: Santiago · Valparaíso · Remoto"),
                            );
                        });
                        ui.end_row();
                    });

                ui.add_space(8.0);
                ui.separator();
                theme::section_title(ui, "Modalidad (verificación estricta)");
                ui.horizontal_wrapped(|ui| {
                    for m in ModalityFilter::ALL {
                        ui.selectable_value(&mut self.filters.modality, m, m.label());
                    }
                });
                let help = match self.filters.modality {
                    ModalityFilter::RemoteOnly => {
                        "Solo ofertas verificadas como remoto real (100% remoto / teletrabajo) con evidencia textual literal. Se ocultan falsos remotos, híbridos y presenciales."
                    }
                    ModalityFilter::Hybrid => {
                        "Solo ofertas con esquema mixto verificado (algunos días remoto y otros presenciales)."
                    }
                    ModalityFilter::Onsite => "Solo ofertas presenciales verificadas.",
                    ModalityFilter::All => {
                        "Muestra todas las ofertas; la modalidad verificada se indica con una insignia en cada fila. El filtro se aplica a la lista de la pestaña 2."
                    }
                };
                ui.label(RichText::new(help).size(12.0).color(theme::TEXT_SOFT));

                ui.add_space(8.0);
                ui.separator();
                theme::section_title(ui, "Portales");
                ui.horizontal(|ui| {
                    if ui.button("Activar todos").clicked() {
                        for e in &mut self.portal_enabled {
                            *e = true;
                        }
                    }
                    if ui.button("Desactivar todos").clicked() {
                        for e in &mut self.portal_enabled {
                            *e = false;
                        }
                    }
                    ui.add_space(12.0);
                    ui.label("Máx. avisos por portal y keyword:");
                    ui.add(
                        egui::DragValue::new(&mut self.filters.max_per_portal)
                            .range(1..=50)
                            .speed(0.2),
                    );
                });
                ui.add_space(4.0);
                ui.columns(2, |cols| {
                    for (col_idx, group) in [(0usize, 1u8), (1usize, 2u8)] {
                        let col = &mut cols[col_idx];
                        let title = if group == 1 {
                            "Grupo 1 · Búsqueda general"
                        } else {
                            "Grupo 2 · Técnico / público / internacional"
                        };
                        col.label(RichText::new(title).size(12.0).strong().color(theme::ACCENT));
                        for (idx, p) in PORTALS.iter().enumerate() {
                            if p.group != group {
                                continue;
                            }
                            col.horizontal(|ui| {
                                if let Some(enabled) = self.portal_enabled.get_mut(idx) {
                                    ui.checkbox(enabled, p.display_name);
                                }
                                if p.needs_browser {
                                    ui.label(RichText::new("navegador (Playwright)").size(11.0).color(theme::WARNING));
                                } else {
                                    ui.label(RichText::new("HTTP").size(11.0).color(theme::TEXT_MUTED));
                                }
                            });
                        }
                    }
                });

                ui.add_space(10.0);
                ui.separator();
                theme::section_title(ui, "Configuración IA");
                ui.horizontal(|ui| {
                    ui.label("API key FreeLLMAPI");
                    ui.add(
                        egui::TextEdit::singleline(&mut self.api_key_text)
                            .desired_width(300.0)
                            .hint_text("opcional - se guarda automáticamente"),
                    );
                });
                ui.label(
                    RichText::new("La clave se guarda en la base de datos y se usa automáticamente. Puedes usar --api-key en la CLI o aquí.")
                        .size(11.0)
                        .color(theme::TEXT_MUTED),
                );
                if self.llm_cfg.api_key != self.api_key_text {
                    ui.horizontal(|ui| {
                        ui.label("Actualizar IA con nueva clave");
                        if ui.button("Guardar").clicked() {
                            self.llm_cfg.api_key = self.api_key_text.clone();
                        }
                    });
                }
                ui.add_space(10.0);
                ui.separator();
                theme::section_title(ui, "Barrido");
                ui.horizontal(|ui| {
                    let run_btn = egui::Button::new(
                        RichText::new("Ejecutar barrido")
                            .strong()
                            .color(Color32::from_rgb(8, 22, 28)),
                    )
                    .fill(theme::ACCENT);
                    if ui.add_enabled(!self.scanning, run_btn).clicked() {
                        let ctx = ui.ctx().clone();
                        self.start_scan(&ctx, false);
                    }
                    let pending_count = self.jobs.iter().filter(|j| j.eval_status != "evaluated").count();
                    let re_btn = egui::Button::new(format!("Reevaluar pendientes ({pending_count})"));
                    if ui
                        .add_enabled(!self.scanning && pending_count > 0, re_btn)
                        .clicked()
                    {
                        let ctx = ui.ctx().clone();
                        self.start_scan(&ctx, true);
                    }
                    if self.scanning {
                        ui.spinner();
                        ui.label(RichText::new("Trabajando…").color(theme::ACCENT));
                    }
                });
                if let Some(err) = &self.filters_error {
                    ui.add_space(4.0);
                    ui.label(RichText::new(format!("Aviso: {err}")).color(theme::DANGER).strong());
                }

                if self.scanning || self.progress_total > 0 {
                    let frac = if self.progress_total > 0 {
                        (self.progress_done as f32 / self.progress_total as f32).clamp(0.0, 1.0)
                    } else {
                        0.0
                    };
                    ui.add_space(6.0);
                    ui.add(
                        egui::ProgressBar::new(frac)
                            .show_percentage()
                            .text(RichText::new(&self.stage).size(12.0)),
                    );
                }

                if let Some(summary) = self.last_summary.clone() {
                    ui.add_space(6.0);
                    ui.group(|ui| {
                        ui.label(RichText::new(summary.headline()).strong().color(theme::TEXT_SOFT));
                        if !summary.errors.is_empty() {
                            ui.add_space(2.0);
                            for e in summary.errors.iter().take(4) {
                                ui.label(RichText::new(format!("• {e}")).size(11.5).color(theme::WARNING));
                            }
                            if summary.errors.len() > 4 {
                                ui.label(
                                    RichText::new(format!("… y {} errores/avisos más (ver log)", summary.errors.len() - 4))
                                        .size(11.5)
                                        .color(theme::TEXT_MUTED),
                                );
                            }
                        }
                    });
                }

                ui.add_space(8.0);
                ui.horizontal(|ui| {
                    theme::section_title(ui, "Log en vivo");
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if ui.small_button("Limpiar log").clicked() {
                            self.scan_log.clear();
                        }
                        ui.label(RichText::new(format!("{} líneas", self.scan_log.len())).size(11.0).color(theme::TEXT_MUTED));
                    });
                });
                egui::Frame::default()
                    .fill(theme::BG_DEEP)
                    .inner_margin(egui::Margin::same(8))
                    .corner_radius(egui::CornerRadius::same(5))
                    .show(ui, |ui| {
                        egui::ScrollArea::vertical()
                            .id_salt("scan_log_scroll")
                            .max_height(220.0)
                            .min_scrolled_height(140.0)
                            .auto_shrink([false, false])
                            .stick_to_bottom(true)
                            .show(ui, |ui| {
                                ui.set_width(ui.available_width());
                                for line in &self.scan_log {
                                    ui.label(
                                        RichText::new(line)
                                            .monospace()
                                            .size(12.0)
                                            .color(log_color(line)),
                                    );
                                }
                            });
                    });
                ui.add_space(12.0);
            });
    }
}
