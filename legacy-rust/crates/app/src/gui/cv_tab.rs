//! Pestaña 3: carga del CV base (`.docx`/`.tex`/`.md`), adaptación a una oferta
//! con IA (o mock), diff editable lado a lado y exportación con formato preservado.

use super::{theme, App, Tab};
use cl_job_radar_core::cv::tailor::tailor_cv;
use cl_job_radar_core::cv::{diff_lines, export_cv, CvDocument, CvFormat, CvProposal, ParagraphEdit};
use cl_job_radar_core::llm::LlmClient;
use eframe::egui::{self, Color32, RichText};
use std::path::{Path, PathBuf};
use std::sync::mpsc;

fn original_text(doc: &CvDocument) -> String {
    match doc.format {
        CvFormat::Docx => doc.extracted_text.clone(),
        CvFormat::Latex => doc.body.clone().unwrap_or_default(),
        CvFormat::Markdown => doc.extracted_text.clone(),
    }
}

impl App {
    /// Ofertas disponibles para adaptar el CV, con etiqueta legible.
    pub(super) fn cv_job_choices(&self) -> Vec<(i64, String)> {
        self.jobs
            .iter()
            .map(|j| {
                let comp = if j.company.trim().is_empty() {
                    "(confidencial)"
                } else {
                    j.company.trim()
                };
                let score = j
                    .match_score
                    .map(|s| format!("{s}"))
                    .unwrap_or_else(|| "—".to_string());
                let status = j.status.label();
                (
                    j.id,
                    format!("#{} · {} — {} · score {score} · {status}", j.id, j.title, comp),
                )
            })
            .collect()
    }

    fn reset_editors_from_doc(&mut self, doc: &CvDocument) {
        match doc.format {
            CvFormat::Docx => {
                let indexed = doc.indexed_paragraphs();
                self.cv_para_indices = indexed.iter().map(|(i, _)| *i).collect();
                self.cv_para_texts = indexed.iter().map(|(_, t)| t.to_string()).collect();
                self.cv_body_text.clear();
            }
            CvFormat::Latex => {
                self.cv_para_indices.clear();
                self.cv_para_texts.clear();
                self.cv_body_text = doc.body.clone().unwrap_or_default();
            }
            CvFormat::Markdown => {
                self.cv_para_indices.clear();
                self.cv_para_texts.clear();
                self.cv_body_text = doc.extracted_text.clone();
            }
        }
    }

    /// Vuelca una propuesta de la IA en los editores (el usuario luego puede editar).
    pub(super) fn adopt_proposal(&mut self, proposal: CvProposal) {
        if let Some(doc) = self.cv_doc.clone() {
            match doc.format {
                CvFormat::Docx => {
                    let indexed = doc.indexed_paragraphs();
                    self.cv_para_indices = indexed.iter().map(|(i, _)| *i).collect();
                    self.cv_para_texts = indexed
                        .iter()
                        .map(|(i, t)| {
                            proposal
                                .edits
                                .iter()
                                .find(|e| e.paragraph_index == *i)
                                .map(|e| e.new_text.clone())
                                .unwrap_or_else(|| t.to_string())
                        })
                        .collect();
                }
                CvFormat::Latex => {
                    self.cv_body_text = proposal
                        .body
                        .clone()
                        .unwrap_or_else(|| doc.body.clone().unwrap_or_default());
                }
                CvFormat::Markdown => {
                    self.cv_body_text = proposal
                        .body
                        .clone()
                        .unwrap_or_else(|| doc.extracted_text.clone());
                }
            }
        }
        self.proposal = Some(proposal);
    }

    /// Construye la propuesta final a partir de lo que hay actualmente en los editores.
    fn build_proposal_from_editors(&mut self) -> Option<CvProposal> {
        let doc = self.cv_doc.clone()?;
        let base = self.proposal.clone();
        let mut p = base.unwrap_or(CvProposal {
            format: doc.format,
            edits: Vec::new(),
            body: None,
            notes: Vec::new(),
            model_used: String::new(),
        });
        p.format = doc.format;
        match doc.format {
            CvFormat::Docx => {
                let mut edits: Vec<ParagraphEdit> = Vec::new();
                for (k, &p_idx) in self.cv_para_indices.iter().enumerate() {
                    let Some(original) = doc.paragraphs.get(p_idx) else {
                        continue;
                    };
                    let Some(text) = self.cv_para_texts.get(k) else {
                        continue;
                    };
                    let new_text = text.trim().to_string();
                    if new_text != original.trim() && !new_text.is_empty() {
                        edits.push(ParagraphEdit {
                            paragraph_index: p_idx,
                            original: original.clone(),
                            new_text,
                        });
                    }
                }
                edits.sort_by_key(|e| e.paragraph_index);
                p.edits = edits;
                p.body = None;
            }
            CvFormat::Latex | CvFormat::Markdown => {
                let mut body = self.cv_body_text.clone();
                if doc.format == CvFormat::Latex && !body.ends_with('\n') {
                    body.push('\n');
                }
                p.body = Some(body);
                p.edits.clear();
            }
        }
        self.proposal = Some(p.clone());
        Some(p)
    }

    /// Texto "adaptado" actual (editores) para calcular el diff en vivo.
    fn current_adapted_text(&self) -> Option<String> {
        let doc = self.cv_doc.as_ref()?;
        match doc.format {
            CvFormat::Docx => Some(self.cv_para_texts.join("\n")),
            CvFormat::Latex | CvFormat::Markdown => Some(self.cv_body_text.clone()),
        }
    }

    fn load_cv_from_path(&mut self, path: &Path) {
        match CvDocument::load(path) {
            Ok(doc) => {
                let name = Path::new(&doc.path)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("CV")
                    .to_string();
                let base_id = match self.db.save_cv_profile(
                    &name,
                    &doc.path,
                    doc.format.as_str(),
                    &doc.extracted_text,
                ) {
                    Ok(id) => Some(id),
                    Err(e) => {
                        self.push_log(format!("[db] no se pudo registrar el perfil de CV: {e}"));
                        None
                    }
                };
                self.cv_base_id = base_id;
                self.proposal = None;
                self.cv_export_message = None;
                self.reset_editors_from_doc(&doc);
                self.cv_message = Some((
                    format!("CV cargado: {} ({})", doc.file_name(), doc.format.label()),
                    false,
                ));
                self.push_log(format!("[cv] CV base cargado desde {}", doc.path));
                self.cv_doc = Some(doc);
                self.reload_cv_profiles();
            }
            Err(e) => {
                self.cv_message = Some((format!("No se pudo cargar el CV: {e}"), true));
            }
        }
    }

    fn load_cv_profile(&mut self, profile_id: i64) {
        let Some(profile) = self.db.get_cv_profile(profile_id).ok().flatten() else {
            self.cv_message = Some(("El perfil de CV ya no existe en la base.".to_string(), true));
            return;
        };
        match CvDocument::load(Path::new(&profile.file_path)) {
            Ok(doc) => {
                self.cv_base_id = Some(profile.id);
                self.proposal = None;
                self.cv_export_message = None;
                self.reset_editors_from_doc(&doc);
                self.cv_message = Some((
                    format!("Perfil «{}» cargado desde {}", profile.name, profile.file_path),
                    false,
                ));
                self.cv_doc = Some(doc);
            }
            Err(e) => {
                self.cv_message = Some((
                    format!(
                        "No se pudo abrir el archivo del perfil «{}» ({}): {e}. Vuelve a cargarlo con «Cargar CV base…».",
                        profile.name, profile.file_path
                    ),
                    true,
                ));
            }
        }
    }

    fn pick_and_load_cv(&mut self) {
        let picked = rfd::FileDialog::new()
            .set_title("Selecciona tu CV base")
            .add_filter("Currículum (.docx, .tex, .md)", &["docx", "tex", "md", "markdown"])
            .pick_file();
        if let Some(path) = picked {
            self.load_cv_from_path(&path);
        }
    }

    fn start_tailor(&mut self, ctx: &egui::Context) {
        if self.tailoring {
            return;
        }
        let Some(doc) = self.cv_doc.clone() else {
            self.cv_message = Some(("Carga primero un CV base.".to_string(), true));
            return;
        };
        let Some(job_id) = self.cv_job_id else {
            self.cv_message = Some((
                "Selecciona la oferta a la que quieres adaptar el CV (ejecuta un barrido en la pestaña 1 si no hay ofertas)."
                    .to_string(),
                true,
            ));
            return;
        };
        let Some(job) = self.jobs.iter().find(|j| j.id == job_id).cloned() else {
            self.cv_message = Some(("La oferta seleccionada ya no existe en la base.".to_string(), true));
            return;
        };
        let filters = self.snapshot_filters();
        let llm = self.llm_cfg.clone();
        let (tx, rx) = mpsc::channel::<Result<CvProposal, String>>();
        self.cv_rx = Some(rx);
        self.tailoring = true;
        self.cv_export_message = None;
        let mode = if llm.mock {
            "mock local (--mock-ai)".to_string()
        } else {
            format!("FreeLLMAPI {}", llm.base_url)
        };
        self.cv_message = Some((
            format!("Adaptando el CV a «{}» con {mode}…", job.title),
            false,
        ));
        let ctx2 = ctx.clone();
        std::thread::spawn(move || {
            let res = (|| -> Result<CvProposal, String> {
                let client = LlmClient::new(llm)
                    .map_err(|e| format!("no se pudo crear el cliente IA: {e}"))?;
                tailor_cv(&client, &doc, &job, &filters).map_err(|e| e.to_string())
            })();
            let _ = tx.send(res);
            ctx2.request_repaint();
        });
    }

    fn export_current(&mut self) {
        let Some(doc) = self.cv_doc.clone() else {
            self.cv_export_message = Some(("Carga primero un CV base.".to_string(), true));
            return;
        };
        let Some(job_id) = self.cv_job_id else {
            self.cv_export_message = Some(("Selecciona la oferta de destino.".to_string(), true));
            return;
        };
        let Some(job) = self.jobs.iter().find(|j| j.id == job_id).cloned() else {
            self.cv_export_message = Some(("La oferta seleccionada ya no existe.".to_string(), true));
            return;
        };
        let Some(proposal) = self.build_proposal_from_editors() else {
            self.cv_export_message = Some(("No hay propuesta que exportar.".to_string(), true));
            return;
        };
        let out_dir = {
            let t = self.output_dir_text.trim();
            if t.is_empty() {
                PathBuf::from("cvs_adaptados")
            } else {
                PathBuf::from(t)
            }
        };
        let company = if job.company.trim().is_empty() {
            "Empresa"
        } else {
            job.company.trim()
        };
        let date_compact = chrono::Local::now().format("%Y%m%d").to_string();
        match export_cv(&doc, &proposal, &out_dir, company, &date_compact) {
            Ok(exported) => {
                let mut msg = format!("CV guardado en {}", exported.output_path);
                if let Some(pdf) = &exported.pdf_path {
                    msg.push_str(&format!(" · PDF: {pdf}"));
                }
                if let Some(notice) = &exported.notice {
                    msg.push_str(&format!(" · {notice}"));
                }
                if let Some(base_id) = self.cv_base_id {
                    match self
                        .db
                        .insert_tailored_cv(job_id, base_id, &exported.diff_json, &exported.output_path)
                    {
                        Ok(_) => self.reload_tailored(),
                        Err(e) => self.push_log(format!("[db] no se pudo registrar el CV adaptado: {e}")),
                    }
                }
                self.push_log(format!("[cv] {msg}"));
                self.cv_export_message = Some((msg, false));
            }
            Err(e) => {
                self.cv_export_message = Some((format!("No se pudo exportar el CV: {e}"), true));
            }
        }
    }

    pub(super) fn tab_cv(&mut self, ui: &mut egui::Ui) {
        egui::ScrollArea::vertical()
            .id_salt("tab_cv_scroll")
            .auto_shrink([false, false])
            .show(ui, |ui| {
                ui.add_space(4.0);
                ui.label(RichText::new("Gestor y adaptador de CV").heading().strong());
                ui.label(
                    RichText::new(
                        "Carga tu CV base (.docx, .tex o .md), elige una oferta y genera una versión adaptada. El formato original se preserva: en .docx solo se reescribe el texto de los párrafos editados; en .tex se conserva el preámbulo.",
                    )
                    .size(12.5)
                    .color(theme::TEXT_MUTED),
                );
                ui.add_space(8.0);

                // ---------- Carga del CV base ----------
                theme::section_title(ui, "1 · CV base");
                ui.horizontal_wrapped(|ui| {
                    let label = if self.cv_doc.is_some() {
                        "Cambiar CV base…"
                    } else {
                        "Cargar CV base…"
                    };
                    if ui.button(label).clicked() {
                        self.pick_and_load_cv();
                    }
                    if let Some(doc) = self.cv_doc.clone() {
                        theme::badge(ui, doc.format.label(), theme::ACCENT);
                        ui.label(RichText::new(doc.file_name()).strong().color(theme::TEXT_SOFT));
                        ui.label(
                            RichText::new(&doc.path)
                                .size(11.5)
                                .color(theme::TEXT_MUTED),
                        );
                        if let Some(id) = self.cv_base_id {
                            ui.label(
                                RichText::new(format!("perfil #{id}")).size(11.5).color(theme::TEXT_MUTED),
                            );
                        }
                    } else {
                        ui.label(
                            RichText::new("Ningún CV cargado todavía. Formatos aceptados: .docx, .tex, .md.")
                                .size(12.0)
                                .color(theme::TEXT_MUTED),
                        );
                    }
                });
                if let Some((msg, is_err)) = &self.cv_message {
                    ui.add_space(2.0);
                    ui.label(
                        RichText::new(msg)
                            .size(12.0)
                            .color(if *is_err { theme::DANGER } else { theme::TEXT_SOFT }),
                    );
                }

                ui.add_space(8.0);
                ui.separator();
                theme::section_title(ui, "2 · Oferta de destino y adaptación");

                let choices = self.cv_job_choices();
                let current_label = choices
                    .iter()
                    .find(|(id, _)| Some(*id) == self.cv_job_id)
                    .map(|(_, l)| l.clone())
                    .unwrap_or_else(|| "Selecciona una oferta…".to_string());
                ui.horizontal_wrapped(|ui| {
                    egui::ComboBox::from_id_salt("cv_job_combo")
                        .width(540.0)
                        .selected_text(RichText::new(current_label).size(12.5))
                        .show_ui(ui, |ui| {
                            if choices.is_empty() {
                                ui.label(
                                    RichText::new("No hay ofertas en la base; ejecuta un barrido primero.")
                                        .size(12.0)
                                        .color(theme::TEXT_MUTED),
                                );
                            }
                            for (id, label) in &choices {
                                ui.selectable_value(&mut self.cv_job_id, Some(*id), label);
                            }
                        });
                    let can_tailor = self.cv_doc.is_some() && self.cv_job_id.is_some() && !self.tailoring;
                    let (btn_fill, btn_text) = if can_tailor {
                        (theme::ACCENT, Color32::from_rgb(8, 22, 28))
                    } else {
                        (Color32::from_rgb(52, 63, 78), theme::TEXT_MUTED)
                    };
                    let btn = egui::Button::new(
                        RichText::new("Adaptar CV a esta oferta")
                            .strong()
                            .color(btn_text),
                    )
                    .fill(btn_fill);
                    if ui.add_enabled(can_tailor, btn).clicked() {
                        let ctx = ui.ctx().clone();
                        self.start_tailor(&ctx);
                    }
                    if self.tailoring {
                        ui.spinner();
                        ui.label(RichText::new("Adaptando…").color(theme::ACCENT));
                    }
                    if choices.is_empty() {
                        if ui.button("Ir a Búsqueda").clicked() {
                            self.tab = Tab::Search;
                        }
                    }
                });
                let mode_txt = if self.llm_cfg.mock {
                    "IA simulada local (--mock-ai): la propuesta es determinista y no llama a FreeLLMAPI."
                } else {
                    "La propuesta se pide a FreeLLMAPI y puede tardar unos segundos; el resultado queda editable antes de guardar."
                };
                ui.label(RichText::new(mode_txt).size(11.5).color(theme::TEXT_MUTED));

                // ---------- Editores lado a lado ----------
                let Some(doc) = self.cv_doc.clone() else {
                    ui.add_space(10.0);
                    ui.group(|ui| {
                        ui.label(
                            RichText::new("Carga un CV base para ver la vista previa y el editor lado a lado.")
                                .color(theme::TEXT_SOFT),
                        );
                    });
                    self.bottom_sections(ui);
                    return;
                };

                ui.add_space(8.0);
                ui.separator();
                theme::section_title(ui, "3 · Diff lado a lado (editable)");

                let orig = original_text(&doc);
                let adapted = self.current_adapted_text().unwrap_or_default();
                let diffs = diff_lines(&orig, &adapted);
                let added = diffs.iter().filter(|d| d.tag == "insert").count();
                let removed = diffs.iter().filter(|d| d.tag == "delete").count();
                let changed_paragraphs = match doc.format {
                    CvFormat::Docx => self
                        .cv_para_indices
                        .iter()
                        .enumerate()
                        .filter(|(k, &idx)| {
                            let o = doc.paragraphs.get(idx).map(|s| s.trim()).unwrap_or("");
                            let n = self.cv_para_texts.get(*k).map(|s| s.trim()).unwrap_or("");
                            o != n
                        })
                        .count(),
                    _ => added + removed,
                };
                ui.horizontal_wrapped(|ui| {
                    if doc.format == CvFormat::Docx {
                        theme::badge(ui, &format!("{changed_paragraphs} párrafos modificados"), if changed_paragraphs > 0 { theme::SUCCESS } else { theme::TEXT_MUTED });
                        ui.label(
                            RichText::new("Solo se reescribe el texto de los párrafos que edites; estilos, fuentes y tablas quedan intactos.")
                                .size(11.5)
                                .color(theme::TEXT_MUTED),
                        );
                    } else {
                        theme::badge(ui, &format!("+{added} líneas"), if added > 0 { theme::SUCCESS } else { theme::TEXT_MUTED });
                        theme::badge(ui, &format!("-{removed} líneas"), if removed > 0 { theme::DANGER } else { theme::TEXT_MUTED });
                        let extra = if doc.format == CvFormat::Latex {
                            "Edita el cuerpo; el preámbulo LaTeX original se conserva tal cual."
                        } else {
                            "Edita libremente el Markdown propuesto."
                        };
                        ui.label(RichText::new(extra).size(11.5).color(theme::TEXT_MUTED));
                    }
                    if ui.small_button("Restaurar original").clicked() {
                        self.proposal = None;
                        self.cv_export_message = None;
                        self.reset_editors_from_doc(&doc);
                        self.cv_message = Some(("Editores restaurados al CV original.".to_string(), false));
                    }
                });
                ui.add_space(4.0);

                match doc.format {
                    CvFormat::Docx => self.docx_side_by_side(ui, &doc),
                    CvFormat::Latex | CvFormat::Markdown => self.text_side_by_side(ui, &doc),
                }

                // Notas de la IA
                if let Some(p) = self.proposal.clone() {
                    if !p.notes.is_empty() {
                        ui.add_space(4.0);
                        egui::CollapsingHeader::new(format!("Notas de la IA ({})", p.notes.len()))
                            .default_open(false)
                            .show(ui, |ui| {
                                if !p.model_used.trim().is_empty() {
                                    ui.label(
                                        RichText::new(format!("Modelo: {}", p.model_used))
                                            .size(11.5)
                                            .color(theme::TEXT_MUTED),
                                    );
                                }
                                for n in &p.notes {
                                    ui.label(RichText::new(format!("• {n}")).size(12.0).color(theme::TEXT_SOFT));
                                }
                            });
                    }
                }

                // Diff línea a línea explícito
                if changed_paragraphs > 0 || added + removed > 0 {
                    ui.add_space(4.0);
                    egui::CollapsingHeader::new("Ver diff línea a línea (original -> adaptado)")
                        .default_open(false)
                        .show(ui, |ui| {
                            let shown: Vec<_> = diffs
                                .iter()
                                .filter(|d| d.tag != "equal")
                                .take(200)
                                .collect();
                            if shown.is_empty() {
                                ui.label(
                                    RichText::new("Sin diferencias visibles.")
                                        .size(12.0)
                                        .color(theme::TEXT_MUTED),
                                );
                            }
                            egui::Grid::new("diff_grid")
                                .num_columns(2)
                                .striped(true)
                                .spacing([16.0, 3.0])
                                .show(ui, |ui| {
                                    ui.label(RichText::new("Original").strong().size(11.5).color(theme::TEXT_MUTED));
                                    ui.label(RichText::new("Adaptado").strong().size(11.5).color(theme::TEXT_MUTED));
                                    ui.end_row();
                                    for d in &shown {
                                        match d.tag.as_str() {
                                            "delete" => {
                                                ui.label(RichText::new(d.old.as_deref().unwrap_or("")).monospace().size(11.5).color(theme::DANGER));
                                                ui.label(RichText::new("-").size(11.5).color(theme::TEXT_MUTED));
                                            }
                                            "insert" => {
                                                ui.label(RichText::new("·").size(11.5).color(theme::TEXT_MUTED));
                                                ui.label(RichText::new(d.new.as_deref().unwrap_or("")).monospace().size(11.5).color(theme::SUCCESS));
                                            }
                                            _ => {
                                                ui.label(RichText::new(d.old.as_deref().unwrap_or("")).monospace().size(11.5).color(theme::TEXT_MUTED));
                                                ui.label(RichText::new(d.new.as_deref().unwrap_or("")).monospace().size(11.5).color(theme::TEXT_MUTED));
                                            }
                                        }
                                        ui.end_row();
                                    }
                                });
                        });
                }

                // ---------- Exportar ----------
                ui.add_space(8.0);
                ui.separator();
                theme::section_title(ui, "4 · Guardar CV adaptado");
                ui.horizontal_wrapped(|ui| {
                    ui.label("Carpeta de salida:");
                    ui.add(
                        egui::TextEdit::singleline(&mut self.output_dir_text)
                            .desired_width(320.0)
                            .hint_text("cvs_adaptados"),
                    );
                    if ui.button("Elegir carpeta…").clicked() {
                        if let Some(dir) = rfd::FileDialog::new()
                            .set_title("Carpeta donde guardar los CV adaptados")
                            .pick_folder()
                        {
                            self.output_dir_text = dir.display().to_string();
                        }
                    }
                });
                ui.horizontal_wrapped(|ui| {
                    let save_btn = egui::Button::new(
                        RichText::new("Guardar CV adaptado").strong().color(Color32::from_rgb(8, 22, 28)),
                    )
                    .fill(theme::SUCCESS);
                    if ui.add_enabled(!self.tailoring && self.cv_job_id.is_some(), save_btn).clicked() {
                        self.export_current();
                    }
                    let job = self.cv_job_id.and_then(|id| self.jobs.iter().find(|j| j.id == id));
                    let company = job.map(|j| j.company.trim()).filter(|c| !c.is_empty()).unwrap_or("Empresa");
                    let ext = doc.format.extension();
                    let hint = if doc.format == CvFormat::Docx {
                        format!("Se guardará como CV_<Empresa>_<AAAAMMDD>.{ext} (se reescriben solo los párrafos editados). PDF opcional si LibreOffice (soffice) está instalado.")
                    } else if doc.format == CvFormat::Latex {
                        format!("Se guardará como CV_<Empresa>_<AAAAMMDD>.{ext} y se compilará a PDF con pdflatex si está instalado (preámbulo original conservado).")
                    } else {
                        "Se guardará como CV_<Empresa>_<AAAAMMDD>.md (sin PDF automático).".to_string()
                    };
                    ui.label(RichText::new(hint).size(11.5).color(theme::TEXT_MUTED));
                    let _ = company;
                });
                if let Some((msg, is_err)) = &self.cv_export_message {
                    ui.add_space(3.0);
                    ui.label(
                        RichText::new(msg)
                            .size(12.0)
                            .strong()
                            .color(if *is_err { theme::DANGER } else { theme::SUCCESS }),
                    );
                }

                self.bottom_sections(ui);
            });
    }

    /// `.docx`: un renglón por párrafo no vacío, original a la izquierda y texto editable a la derecha.
    fn docx_side_by_side(&mut self, ui: &mut egui::Ui, doc: &CvDocument) {
        let avail = (ui.available_height() - 240.0).clamp(240.0, 520.0);
        egui::Frame::default()
            .fill(theme::BG_CARD)
            .inner_margin(egui::Margin::same(8))
            .corner_radius(egui::CornerRadius::same(6))
            .show(ui, |ui| {
                egui::ScrollArea::vertical()
                    .id_salt("cv_docx_scroll")
                    .max_height(avail)
                    .auto_shrink([false, false])
                    .show(ui, |ui| {
                        ui.columns(2, |cols| {
                            cols[0].label(
                                RichText::new("Original (solo lectura)")
                                    .size(11.5)
                                    .strong()
                                    .color(theme::TEXT_MUTED),
                            );
                            cols[1].label(
                                RichText::new("Versión adaptada (editable)")
                                    .size(11.5)
                                    .strong()
                                    .color(theme::ACCENT),
                            );
                        });
                        ui.add_space(4.0);
                        for k in 0..self.cv_para_indices.len() {
                            let p_idx = self.cv_para_indices[k];
                            let Some(original) = doc.paragraphs.get(p_idx).cloned() else {
                                continue;
                            };
                            let Some(text) = self.cv_para_texts.get_mut(k) else {
                                continue;
                            };
                            let changed = text.trim() != original.trim();
                            ui.columns(2, |cols| {
                                let left_bg = if changed {
                                    Color32::from_rgba_unmultiplied(240, 108, 108, 24)
                                } else {
                                    Color32::TRANSPARENT
                                };
                                egui::Frame::default()
                                    .fill(left_bg)
                                    .inner_margin(egui::Margin::symmetric(6, 4))
                                    .corner_radius(egui::CornerRadius::same(4))
                                    .show(&mut cols[0], |ui| {
                                        ui.set_width(ui.available_width());
                                        ui.label(
                                            RichText::new(original.as_str())
                                                .size(12.5)
                                                .color(if changed { Color32::from_rgb(244, 170, 162) } else { theme::TEXT_SOFT }),
                                        );
                                    });
                                let right_bg = if changed {
                                    Color32::from_rgba_unmultiplied(86, 200, 132, 22)
                                } else {
                                    theme::BG_DEEP
                                };
                                egui::Frame::default()
                                    .fill(right_bg)
                                    .inner_margin(egui::Margin::symmetric(6, 3))
                                    .corner_radius(egui::CornerRadius::same(4))
                                    .show(&mut cols[1], |ui| {
                                        ui.set_width(ui.available_width());
                                        ui.add(
                                            egui::TextEdit::multiline(text)
                                                .desired_rows(1)
                                                .desired_width(f32::INFINITY)
                                                .font(egui::FontId::proportional(12.5)),
                                        );
                                    });
                            });
                            ui.add_space(3.0);
                        }
                    });
            });
    }

    /// `.tex` / `.md`: original a la izquierda, editor multilínea a la derecha.
    fn text_side_by_side(&mut self, ui: &mut egui::Ui, doc: &CvDocument) {
        let orig = original_text(doc);
        let is_latex = doc.format == CvFormat::Latex;
        let avail = (ui.available_height() - 240.0).clamp(240.0, 520.0);
        ui.columns(2, |cols| {
            egui::Frame::default()
                .fill(theme::BG_CARD)
                .inner_margin(egui::Margin::same(8))
                .corner_radius(egui::CornerRadius::same(6))
                .show(&mut cols[0], |ui| {
                    ui.label(
                        RichText::new(if is_latex {
                            "Cuerpo original (solo lectura)"
                        } else {
                            "Original (solo lectura)"
                        })
                        .size(11.5)
                        .strong()
                        .color(theme::TEXT_MUTED),
                    );
                    ui.add_space(3.0);
                    egui::ScrollArea::vertical()
                        .id_salt("cv_orig_scroll")
                        .max_height(avail)
                        .auto_shrink([false, false])
                        .show(ui, |ui| {
                            ui.add(
                                egui::Label::new(
                                    RichText::new(orig.as_str())
                                        .monospace()
                                        .size(12.0)
                                        .color(theme::TEXT_SOFT),
                                )
                                .wrap(),
                            );
                        });
                });
            egui::Frame::default()
                .fill(theme::BG_CARD)
                .inner_margin(egui::Margin::same(8))
                .corner_radius(egui::CornerRadius::same(6))
                .show(&mut cols[1], |ui| {
                    ui.label(
                        RichText::new(if is_latex {
                            "Cuerpo adaptado (editable)"
                        } else {
                            "Versión adaptada (editable)"
                        })
                        .size(11.5)
                        .strong()
                        .color(theme::ACCENT),
                    );
                    ui.add_space(3.0);
                    let rows = self.cv_body_text.lines().count().clamp(12, 40);
                    ui.add(
                        egui::TextEdit::multiline(&mut self.cv_body_text)
                            .code_editor()
                            .desired_rows(rows)
                            .desired_width(f32::INFINITY),
                    );
                });
        });
    }

    fn bottom_sections(&mut self, ui: &mut egui::Ui) {
        ui.add_space(10.0);
        ui.separator();
        theme::section_title(ui, "CV base guardados");
        if self.cv_profiles.is_empty() {
            ui.label(
                RichText::new("Aún no hay CV guardados en la base; al cargar uno quedará registrado aquí.")
                    .size(12.0)
                    .color(theme::TEXT_MUTED),
            );
        }
        let mut to_load: Option<i64> = None;
        for p in &self.cv_profiles {
            ui.horizontal_wrapped(|ui| {
                theme::badge(ui, &p.format.to_uppercase(), theme::ACCENT);
                ui.label(RichText::new(&p.name).strong().color(theme::TEXT_SOFT));
                ui.label(
                    RichText::new(format!("· {} · actualizado {}", p.file_path, p.updated_at))
                        .size(11.5)
                        .color(theme::TEXT_MUTED),
                );
                if ui.small_button("Usar").clicked() {
                    to_load = Some(p.id);
                }
            });
        }
        if let Some(id) = to_load {
            self.load_cv_profile(id);
        }

        ui.add_space(8.0);
        theme::section_title(ui, &format!("CV adaptados generados ({})", self.tailored.len()));
        if self.tailored.is_empty() {
            ui.label(
                RichText::new("Todavía no has exportado CV adaptados.")
                    .size(12.0)
                    .color(theme::TEXT_MUTED),
            );
        }
        for t in self.tailored.iter().take(12) {
            let job_title = self
                .jobs
                .iter()
                .find(|j| j.id == t.job_id)
                .map(|j| j.title.clone())
                .unwrap_or_else(|| format!("oferta #{}", t.job_id));
            ui.horizontal_wrapped(|ui| {
                ui.label(
                    RichText::new(format!("• {}", t.output_path))
                        .size(12.0)
                        .color(theme::TEXT_SOFT),
                );
                ui.label(
                    RichText::new(format!("-> {job_title} · {}", t.created_at))
                        .size(11.5)
                        .color(theme::TEXT_MUTED),
                );
            });
        }
        ui.add_space(12.0);
    }
}
