//! Pestaña 2: tabla ordenable de ofertas + panel lateral de análisis IA.

use super::{theme, App, SortKey, Tab};
use cl_job_radar_core::models::*;
use cl_job_radar_scrapers::portal_info;
use eframe::egui::{self, Color32, RichText};
use egui_extras::{Column, TableBuilder};
use std::cmp::Ordering;

fn modality_rank(m: Option<VerifiedModality>) -> u8 {
    match m {
        Some(VerifiedModality::RealRemote) => 0,
        Some(VerifiedModality::Hybrid) => 1,
        Some(VerifiedModality::Onsite) => 2,
        Some(VerifiedModality::FakeRemote) => 3,
        Some(VerifiedModality::Unclear) => 4,
        None => 5,
    }
}

fn status_rank(s: JobStatus) -> u8 {
    match s {
        JobStatus::New => 0,
        JobStatus::Saved => 1,
        JobStatus::Applied => 2,
        JobStatus::Ignored => 3,
    }
}

fn compare_jobs(a: &Job, b: &Job, key: SortKey) -> Ordering {
    match key {
        SortKey::Score => a.match_score.unwrap_or(-1).cmp(&b.match_score.unwrap_or(-1)),
        SortKey::Title => a.title.to_lowercase().cmp(&b.title.to_lowercase()),
        SortKey::Company => a.company.to_lowercase().cmp(&b.company.to_lowercase()),
        SortKey::Date => a
            .published_at
            .as_deref()
            .unwrap_or("")
            .cmp(b.published_at.as_deref().unwrap_or("")),
        SortKey::Portal => a.source.cmp(&b.source),
        SortKey::Modality => modality_rank(a.verified_modality).cmp(&modality_rank(b.verified_modality)),
        SortKey::Status => status_rank(a.status).cmp(&status_rank(b.status)),
    }
}

fn sort_button(ui: &mut egui::Ui, label: &str, key: SortKey, cur: SortKey, asc: bool) -> bool {
    let text = if key == cur {
        format!("{label} {}", if asc { "^" } else { "v" })
    } else {
        label.to_string()
    };
    ui.selectable_label(key == cur, RichText::new(text).strong().size(12.5))
        .clicked()
}

fn apply_sort(sort_key: &mut SortKey, sort_asc: &mut bool, clicked: SortKey) {
    if *sort_key == clicked {
        *sort_asc = !*sort_asc;
    } else {
        *sort_key = clicked;
        // Score y fecha suelen quererse de mayor a menor; el resto A→Z.
        *sort_asc = !matches!(clicked, SortKey::Score | SortKey::Date);
    }
}

impl App {
    /// Índices de `self.jobs` visibles según el filtro estricto de modalidad,
    /// ordenados por la columna activa (con desempate estable por id).
    pub(super) fn visible_order(&self) -> Vec<usize> {
        let modality = self.filters.modality;
        let mut idxs: Vec<usize> = self
            .jobs
            .iter()
            .enumerate()
            .filter(|(_, j)| match j.verified_modality {
                Some(v) => modality.matches(v),
                None => modality == ModalityFilter::All,
            })
            .map(|(i, _)| i)
            .collect();
        let key = self.sort_key;
        let asc = self.sort_asc;
        idxs.sort_by(|&a, &b| {
            let ord = compare_jobs(&self.jobs[a], &self.jobs[b], key)
                .then_with(|| self.jobs[b].id.cmp(&self.jobs[a].id));
            if asc {
                ord
            } else {
                ord.reverse()
            }
        });
        idxs
    }

    pub(super) fn tab_jobs(&mut self, ui: &mut egui::Ui) {
        let avail_w = ui.available_width();
        let avail_h = ui.available_height();
        if avail_w >= 900.0 {
            // Reparto explícito del ancho: la tabla recibe su propio `ui` acotado para
            // que TableBuilder no invada el panel de detalle.
            let detail_w = (avail_w * 0.34).clamp(360.0, 480.0);
            let left_w = (avail_w - detail_w - 14.0).max(400.0);
            ui.horizontal_top(|ui| {
                ui.allocate_ui_with_layout(
                    egui::vec2(left_w, avail_h),
                    egui::Layout::top_down(egui::Align::Min),
                    |ui| self.jobs_table(ui),
                );
                ui.separator();
                let rest = ui.available_width().max(300.0);
                ui.allocate_ui_with_layout(
                    egui::vec2(rest, avail_h),
                    egui::Layout::top_down(egui::Align::Min),
                    |ui| self.job_detail_panel(ui),
                );
            });
        } else {
            // Ventana angosta: tabla arriba y detalle debajo en un scroll único.
            egui::ScrollArea::vertical()
                .id_salt("jobs_narrow_scroll")
                .auto_shrink([false, false])
                .show(ui, |ui| {
                    self.jobs_table(ui);
                    ui.separator();
                    self.job_detail_panel(ui);
                });
        }
    }

    fn jobs_table(&mut self, ui: &mut egui::Ui) {
        let order = self.visible_order();
        let total = self.jobs.len();
        let visible = order.len();
        let evaluated = self.jobs.iter().filter(|j| j.is_evaluated()).count();
        let pending = total - evaluated;
        let modality = self.filters.modality;
        let sort_key = self.sort_key;
        let sort_asc = self.sort_asc;
        let selected_id = self.selected_job_id;

        ui.add_space(4.0);
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new("Ofertas y análisis").heading().strong());
            ui.label(
                RichText::new(format!(
                    "{visible} visibles de {total} · {evaluated} evaluadas · {pending} pendientes"
                ))
                .size(12.5)
                .color(theme::TEXT_MUTED),
            );
            if modality != ModalityFilter::All {
                theme::badge(ui, &format!("Filtro: {}", modality.label()), theme::ACCENT);
            }
        });
        ui.label(
            RichText::new(
                "Haz clic en una oferta para ver el análisis IA, la evidencia remota y cambiar su estado. Pulsa los encabezados para ordenar.",
            )
            .size(12.0)
            .color(theme::TEXT_MUTED),
        );
        ui.add_space(4.0);

        if total == 0 {
            let mut go_search = false;
            ui.add_space(36.0);
            ui.vertical_centered(|ui| {
                ui.label(
                    RichText::new("Todavía no hay ofertas en la base.")
                        .size(16.0)
                        .strong()
                        .color(theme::TEXT_SOFT),
                );
                ui.label(
                    RichText::new("Ve a la pestaña 1, configura los filtros y pulsa «Ejecutar barrido».")
                        .size(13.0)
                        .color(theme::TEXT_MUTED),
                );
                ui.add_space(8.0);
                if ui.button("Ir a Búsqueda y filtros").clicked() {
                    go_search = true;
                }
            });
            if go_search {
                self.tab = Tab::Search;
            }
            return;
        }

        if visible == 0 {
            ui.add_space(24.0);
            ui.vertical_centered(|ui| {
                ui.label(
                    RichText::new(format!(
                        "Ninguna oferta coincide con el filtro de modalidad «{}».",
                        modality.label()
                    ))
                    .strong()
                    .color(theme::TEXT_SOFT),
                );
                ui.label(
                    RichText::new("Cambia el toggle en la pestaña 1 (por ejemplo, a «Todas») o ejecuta un nuevo barrido.")
                        .size(12.5)
                        .color(theme::TEXT_MUTED),
                );
            });
            return;
        }

        let jobs = &self.jobs;
        let mut clicked: Option<i64> = None;
        let mut sort_click: Option<SortKey> = None;

        TableBuilder::new(ui)
            .striped(true)
            .resizable(true)
            .cell_layout(egui::Layout::left_to_right(egui::Align::Center))
            .column(Column::initial(64.0).at_least(54.0))
            .column(Column::initial(86.0).at_least(72.0))
            .column(Column::initial(90.0).at_least(72.0))
            .column(Column::initial(122.0).at_least(92.0))
            .column(Column::remainder().at_least(200.0))
            .column(Column::initial(150.0).at_least(100.0))
            .column(Column::initial(98.0).at_least(80.0))
            .header(28.0, |mut header| {
                header.col(|ui| {
                    if sort_button(ui, "Score", SortKey::Score, sort_key, sort_asc) {
                        sort_click = Some(SortKey::Score);
                    }
                });
                header.col(|ui| {
                    if sort_button(ui, "Fecha", SortKey::Date, sort_key, sort_asc) {
                        sort_click = Some(SortKey::Date);
                    }
                });
                header.col(|ui| {
                    if sort_button(ui, "Portal", SortKey::Portal, sort_key, sort_asc) {
                        sort_click = Some(SortKey::Portal);
                    }
                });
                header.col(|ui| {
                    if sort_button(ui, "Modalidad", SortKey::Modality, sort_key, sort_asc) {
                        sort_click = Some(SortKey::Modality);
                    }
                });
                header.col(|ui| {
                    if sort_button(ui, "Título", SortKey::Title, sort_key, sort_asc) {
                        sort_click = Some(SortKey::Title);
                    }
                });
                header.col(|ui| {
                    if sort_button(ui, "Empresa", SortKey::Company, sort_key, sort_asc) {
                        sort_click = Some(SortKey::Company);
                    }
                });
                header.col(|ui| {
                    if sort_button(ui, "Estado", SortKey::Status, sort_key, sort_asc) {
                        sort_click = Some(SortKey::Status);
                    }
                });
            })
            .body(|body| {
                body.rows(28.0, order.len(), |mut row| {
                    let idx = order[row.index()];
                    let job = &jobs[idx];
                    let is_sel = selected_id == Some(job.id);
                    row.col(|ui| {
                        let score_txt = job
                            .match_score
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| "—".to_string());
                        if ui
                            .selectable_label(
                                is_sel,
                                RichText::new(score_txt)
                                    .strong()
                                    .color(theme::score_color(job.match_score)),
                            )
                            .clicked()
                        {
                            clicked = Some(job.id);
                        }
                    });
                    row.col(|ui| {
                        ui.label(
                            RichText::new(job.published_at.as_deref().unwrap_or("—"))
                                .size(12.0)
                                .color(theme::TEXT_SOFT),
                        );
                    });
                    row.col(|ui| {
                        ui.label(RichText::new(&job.source).size(12.0).color(theme::TEXT_SOFT));
                    });
                    row.col(|ui| match job.verified_modality {
                        Some(m) => {
                            theme::modality_badge(ui, m);
                        }
                        None => {
                            ui.label(RichText::new("Pendiente").size(11.5).color(theme::TEXT_MUTED));
                        }
                    });
                    row.col(|ui| {
                        if ui
                            .selectable_label(is_sel, RichText::new(&job.title).strong())
                            .clicked()
                        {
                            clicked = Some(job.id);
                        }
                    });
                    row.col(|ui| {
                        if job.company.trim().is_empty() {
                            ui.label(
                                RichText::new("(confidencial)")
                                    .size(12.5)
                                    .color(theme::TEXT_MUTED),
                            );
                        } else {
                            ui.label(RichText::new(&job.company).size(12.5).color(theme::TEXT_SOFT));
                        }
                    });
                    row.col(|ui| {
                        theme::status_badge(ui, job.status);
                    });
                });
            });

        if let Some(id) = clicked {
            self.selected_job_id = Some(id);
        }
        if let Some(key) = sort_click {
            apply_sort(&mut self.sort_key, &mut self.sort_asc, key);
        }
    }

    fn job_detail_panel(&mut self, ui: &mut egui::Ui) {
        ui.add_space(4.0);
        let Some(job) = self
            .selected_job_id
            .and_then(|id| self.jobs.iter().find(|j| j.id == id).cloned())
        else {
            ui.vertical_centered(|ui| {
                ui.add_space(40.0);
                ui.label(
                    RichText::new("Selecciona una oferta")
                        .strong()
                        .size(15.0)
                        .color(theme::TEXT_SOFT),
                );
                ui.label(
                    RichText::new(
                        "Aquí verás el resumen IA, fortalezas, brechas, la evidencia remota y podrás cambiar el estado.",
                    )
                    .size(12.5)
                    .color(theme::TEXT_MUTED),
                );
            });
            return;
        };

        let mut new_status = job.status;
        let mut status_changed = false;
        egui::ScrollArea::vertical()
            .id_salt("detalle_oferta_scroll")
            .auto_shrink([false, false])
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.label(
                    RichText::new(&job.title)
                        .size(17.0)
                        .strong()
                        .color(Color32::from_rgb(236, 242, 248)),
                );
                ui.add_space(2.0);
                ui.horizontal_wrapped(|ui| {
                    let comp = if job.company.trim().is_empty() {
                        "Empresa confidencial".to_string()
                    } else {
                        job.company.clone()
                    };
                    ui.label(RichText::new(comp).strong().color(theme::TEXT_SOFT));
                    if !job.location.trim().is_empty() {
                        ui.label(
                            RichText::new(format!("· {}", job.location.trim()))
                                .color(theme::TEXT_MUTED),
                        );
                    }
                });
                ui.horizontal_wrapped(|ui| {
                    let portal = portal_info(&job.source)
                        .map(|p| p.display_name)
                        .unwrap_or(job.source.as_str());
                    ui.label(
                        RichText::new(format!("Portal: {portal} ({})", job.source))
                            .size(12.0)
                            .color(theme::TEXT_MUTED),
                    );
                    if !job.also_seen_on.is_empty() {
                        ui.label(
                            RichText::new(format!("· también en: {}", job.also_seen_on.join(", ")))
                                .size(12.0)
                                .color(theme::TEXT_MUTED),
                        );
                    }
                });
                ui.horizontal_wrapped(|ui| {
                    if let Some(date) = &job.published_at {
                        ui.label(
                            RichText::new(format!("Publicado: {date}"))
                                .size(12.0)
                                .color(theme::TEXT_MUTED),
                        );
                    }
                    if let Some(sal) = &job.salary_raw {
                        ui.label(
                            RichText::new(format!("· Sueldo: {sal}"))
                                .size(12.0)
                                .color(theme::TEXT_MUTED),
                        );
                    }
                    if let Some(pm) = &job.portal_modality {
                        ui.label(
                            RichText::new(format!("· Etiqueta del portal: {pm}"))
                                .size(12.0)
                                .color(theme::TEXT_MUTED),
                        );
                    }
                });
                ui.add_space(6.0);
                ui.horizontal_wrapped(|ui| {
                    match job.verified_modality {
                        Some(m) => {
                            theme::modality_badge(ui, m);
                        }
                        None => {
                            theme::badge(ui, "Sin evaluar", theme::TEXT_MUTED);
                        }
                    }
                    theme::status_badge(ui, job.status);
                    if let Some(score) = job.match_score {
                        ui.label(
                            RichText::new(format!("Match {score}/100"))
                                .strong()
                                .color(theme::score_color(Some(score))),
                        );
                    }
                    if let Some(model) = &job.llm_model_used {
                        if !model.is_empty() {
                            ui.label(
                                RichText::new(format!("IA: {model}"))
                                    .size(11.5)
                                    .color(theme::TEXT_MUTED),
                            );
                        }
                    }
                });
                if !job.is_evaluated() {
                    ui.add_space(4.0);
                    ui.label(RichText::new("Evaluación pendiente").strong().color(theme::WARNING));
                    if let Some(err) = &job.eval_error {
                        ui.label(RichText::new(err).size(11.5).color(theme::DANGER));
                    }
                    ui.label(
                        RichText::new(
                            "La modalidad mostrada proviene de la heurística local. Usa «Reevaluar pendientes» en la pestaña 1 para reintentar la IA.",
                        )
                        .size(11.5)
                        .color(theme::TEXT_MUTED),
                    );
                }
                ui.add_space(6.0);

                // Estado del aviso
                ui.horizontal_wrapped(|ui| {
                    ui.label(RichText::new("Estado:").size(12.5).color(theme::TEXT_MUTED));
                    for s in JobStatus::ALL {
                        ui.selectable_value(&mut new_status, s, s.label());
                    }
                });
                if new_status != job.status {
                    status_changed = true;
                }

                ui.add_space(4.0);
                ui.separator();
                theme::section_title(ui, "Evidencia de modalidad");
                match job.remote_evidence.as_deref().map(str::trim) {
                    Some(ev) if !ev.is_empty() => {
                        ui.label(
                            RichText::new("Cita textual del aviso:")
                                .size(11.5)
                                .color(theme::TEXT_MUTED),
                        );
                        ui.indent("evidencia_remota", |ui| {
                            ui.label(
                                RichText::new(format!("«{ev}»"))
                                    .italics()
                                    .color(theme::TEXT_SOFT),
                            );
                        });
                    }
                    _ => {
                        ui.label(
                            RichText::new("Sin evidencia textual literal verificada.")
                                .size(12.0)
                                .color(theme::TEXT_MUTED),
                        );
                    }
                }
                if let Some(notes) = job.remote_notes.as_deref().map(str::trim) {
                    if !notes.is_empty() {
                        ui.add_space(2.0);
                        ui.label(
                            RichText::new("Alcance / notas:")
                                .size(11.5)
                                .color(theme::TEXT_MUTED),
                        );
                        ui.indent("notas_remotas", |ui| {
                            ui.label(RichText::new(notes).size(12.0).color(theme::TEXT_SOFT));
                        });
                    }
                }

                ui.add_space(6.0);
                ui.separator();
                theme::section_title(ui, "Análisis IA");
                if job.ai_summary.is_none() && job.ai_pros.is_empty() && job.ai_gaps.is_empty() {
                    ui.label(
                        RichText::new("Sin análisis IA todavía.")
                            .size(12.0)
                            .color(theme::TEXT_MUTED),
                    );
                }
                if let Some(sum) = job.ai_summary.as_deref().map(str::trim) {
                    if !sum.is_empty() {
                        ui.label(RichText::new(sum).color(theme::TEXT_SOFT));
                        ui.add_space(4.0);
                    }
                }
                if !job.ai_pros.is_empty() {
                    ui.label(
                        RichText::new("Fortalezas")
                            .strong()
                            .size(12.5)
                            .color(theme::SUCCESS),
                    );
                    for p in &job.ai_pros {
                        ui.horizontal_wrapped(|ui| {
                            ui.label(RichText::new("•").color(theme::SUCCESS));
                            ui.label(RichText::new(p).size(13.0));
                        });
                    }
                    ui.add_space(4.0);
                }
                if !job.ai_gaps.is_empty() {
                    ui.label(
                        RichText::new("Brechas / riesgos")
                            .strong()
                            .size(12.5)
                            .color(theme::WARNING),
                    );
                    for g in &job.ai_gaps {
                        ui.horizontal_wrapped(|ui| {
                            ui.label(RichText::new("•").color(theme::WARNING));
                            ui.label(RichText::new(g).size(13.0));
                        });
                    }
                    ui.add_space(4.0);
                }
                if let Some(draft) = job.draft_message.as_deref().map(str::trim) {
                    if !draft.is_empty() {
                        egui::CollapsingHeader::new("Mensaje borrador de postulación")
                            .default_open(false)
                            .show(ui, |ui| {
                                ui.label(RichText::new(draft).color(theme::TEXT_SOFT));
                            });
                    }
                }

                ui.add_space(4.0);
                ui.separator();
                if job.url.trim().is_empty() {
                    ui.label(
                        RichText::new("Sin enlace al aviso.")
                            .size(12.0)
                            .color(theme::TEXT_MUTED),
                    );
                } else {
                    ui.hyperlink_to("Abrir oferta en el portal", &job.url);
                }
                ui.label(
                    RichText::new(format!(
                        "ID interno: #{} · external_id: {}",
                        job.id, job.external_id
                    ))
                    .size(11.0)
                    .color(theme::TEXT_MUTED),
                );
                egui::CollapsingHeader::new("Descripción completa del aviso")
                    .default_open(false)
                    .show(ui, |ui| {
                        if job.description.trim().is_empty() {
                            ui.label(
                                RichText::new("El portal no entregó descripción.")
                                    .size(12.0)
                                    .color(theme::TEXT_MUTED),
                            );
                        } else {
                            ui.label(
                                RichText::new(job.description.trim())
                                    .size(12.5)
                                    .color(theme::TEXT_SOFT),
                            );
                        }
                    });
                ui.add_space(10.0);
            });

        if status_changed && new_status != job.status {
            match self.db.set_status(job.id, new_status) {
                Ok(()) => self.reload_jobs(),
                Err(e) => self.push_log(format!(
                    "[db] no se pudo cambiar el estado de #{}: {e}",
                    job.id
                )),
            }
        }
    }
}
