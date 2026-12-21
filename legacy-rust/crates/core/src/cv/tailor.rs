//! Propuesta de adaptación del CV a una oferta concreta. La IA solo puede editar texto
//! existente: no se le permite inventar experiencia, empresas, títulos ni fechas, ni
//! tocar el preámbulo de LaTeX o el diseño del `.docx`.
//! En modo `--mock-ai` se genera una propuesta determinista local.

use super::{latex, CvDocument, CvError, CvFormat, CvProposal, ParagraphEdit};
use crate::llm::{LlmClient, LlmError};
use crate::models::{Job, SearchFilters};
use crate::normalize::{contains_term, normalize_text, truncate_chars};
use crate::scoring::scoring_terms;
use crate::serde_util::{de_string, de_string_vec, de_usize_opt};
use serde::Deserialize;

const SYSTEM_PROMPT: &str = r#"Eres un especialista en reclutamiento y redacción de CV en Chile.
Tu tarea es ADAPTAR un CV existente a una oferta de empleo sin alterar su formato ni inventar información.

Reglas obligatorias:
1. NUNCA inventes experiencia, empresas, cargos, fechas, títulos, certificaciones ni tecnologías que no aparezcan en el CV original.
2. Solo puedes reformular, reordenar palabras y destacar lo que YA existe en el CV, usando el vocabulario de la oferta.
3. No cambies el diseño: en .docx solo devuelves el texto nuevo de párrafos existentes; en .tex solo el cuerpo (no el preámbulo); en .md el contenido completo.
4. No agregues secciones nuevas ni elimines información real. Mantén un tono profesional y conciso en español.
5. Responde ÚNICAMENTE con un objeto JSON válido, sin texto adicional ni cercas markdown.

Formatos de respuesta según el tipo de CV:
- DOCX: {"changes":[{"paragraph_index":<índice del párrafo>,"new_text":"<texto completo del párrafo ya adaptado>"}],"notes":["<cambio breve>"]}
  Usa solo índices de párrafos mostrados en el CV. Incluye solo los párrafos que realmente cambian.
- TEX: {"body":"<cuerpo LaTeX completo adaptado, sin \\begin{document} ni \\end{document}>","notes":["..."]}
  No incluyas \\documentclass, \\usepackage, \\begin{document} ni \\end{document}.
- MD: {"content":"<contenido Markdown completo adaptado>","notes":["..."]}"#;

#[derive(Debug, Deserialize)]
struct DocxChangeRaw {
    #[serde(default, alias = "paragraphIndex", alias = "index", deserialize_with = "de_usize_opt")]
    paragraph_index: Option<usize>,
    #[serde(default, alias = "newText", alias = "text", deserialize_with = "de_string")]
    new_text: String,
}

#[derive(Debug, Deserialize)]
struct DocxResponse {
    #[serde(default)]
    changes: Vec<DocxChangeRaw>,
    #[serde(default, deserialize_with = "de_string_vec")]
    notes: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct BodyResponse {
    #[serde(default, deserialize_with = "de_string")]
    body: String,
    #[serde(default, deserialize_with = "de_string")]
    content: String,
    #[serde(default, deserialize_with = "de_string_vec")]
    notes: Vec<String>,
}

fn job_context_block(job: &Job, filters: &SearchFilters) -> String {
    let mut terms = scoring_terms(filters);
    terms.truncate(15);
    format!(
        "OFERTA DE EMPLEO\nTítulo: {}\nEmpresa: {}\nUbicación: {}\nModalidad (portal): {}\nModalidad verificada: {}\nSueldo: {}\nTérminos de búsqueda del usuario: {}\n\nDescripción:\n{}\n",
        job.title,
        if job.company.trim().is_empty() { "(confidencial)" } else { &job.company },
        job.location,
        job.portal_modality.as_deref().unwrap_or("(no informada)"),
        job.verified_modality.map(|m| m.as_str()).unwrap_or("(sin verificar)"),
        job.salary_raw.as_deref().unwrap_or("(no informado)"),
        if terms.is_empty() { "(ninguno)".to_string() } else { terms.join(", ") },
        truncate_chars(&job.description, 6000),
    )
}

fn user_prompt(doc: &CvDocument, job: &Job, filters: &SearchFilters) -> String {
    let ctx = job_context_block(job, filters);
    match doc.format {
        CvFormat::Docx => {
            let mut listing = String::new();
            for (i, text) in doc.indexed_paragraphs() {
                listing.push_str(&format!("[{i}] {text}\n"));
            }
            format!(
                "{ctx}\nCV ACTUAL (DOCX) — párrafos con su índice real:\n{listing}\nDevuelve JSON {{\"changes\":[{{\"paragraph_index\":N,\"new_text\":\"...\"}}],\"notes\":[...]}} adaptando solo los párrafos que aporten a esta oferta."
            )
        }
        CvFormat::Latex => {
            format!(
                "{ctx}\nPREÁMBULO LaTeX (NO SE PUEDE MODIFICAR, solo contexto):\n{}\nCUERPO LaTeX ACTUAL (esto sí se puede adaptar):\n{}\nDevuelve JSON {{\"body\":\"...\",\"notes\":[...]}} con el cuerpo adaptado.",
                truncate_chars(doc.preamble.as_deref().unwrap_or(""), 2500),
                truncate_chars(doc.body.as_deref().unwrap_or(""), 8000),
            )
        }
        CvFormat::Markdown => {
            format!(
                "{ctx}\nCV ACTUAL (Markdown):\n{}\nDevuelve JSON {{\"content\":\"...\",\"notes\":[...]}} con el CV adaptado.",
                truncate_chars(doc.extracted_text.trim(), 9000),
            )
        }
    }
}

fn max_new_len(original: &str) -> usize {
    (original.chars().count() * 3 + 300).max(500)
}

/// Pide a la IA (o genera en modo mock) una propuesta de CV adaptado.
pub fn tailor_cv(
    client: &LlmClient,
    doc: &CvDocument,
    job: &Job,
    filters: &SearchFilters,
) -> Result<CvProposal, CvError> {
    if client.is_mock() {
        return Ok(mock_tailor(doc, job, filters));
    }
    let user = user_prompt(doc, job, filters);
    match doc.format {
        CvFormat::Docx => {
            let (resp, model): (DocxResponse, String) = client
                .chat_json(SYSTEM_PROMPT, &user)
                .map_err(|e: LlmError| CvError::Llm(e.to_string()))?;
            let mut edits: Vec<ParagraphEdit> = Vec::new();
            let mut notes = resp.notes;
            for ch in resp.changes {
                let Some(idx) = ch.paragraph_index else {
                    notes.push("Se ignoró un cambio sin paragraph_index válido".into());
                    continue;
                };
                let Some(original) = doc.paragraphs.get(idx) else {
                    notes.push(format!("Se ignoró un cambio con índice fuera de rango ({idx})"));
                    continue;
                };
                if original.trim().is_empty() {
                    notes.push(format!("Se ignoró un cambio sobre el párrafo vacío {idx}"));
                    continue;
                }
                let new_text = ch.new_text.trim().to_string();
                if new_text == original.trim() || new_text.is_empty() {
                    continue;
                }
                if new_text.chars().count() > max_new_len(original) {
                    notes.push(format!(
                        "Se ignoró el cambio del párrafo {idx}: es demasiado largo respecto al original"
                    ));
                    continue;
                }
                if edits.iter().any(|e| e.paragraph_index == idx) {
                    notes.push(format!("Se ignoró un cambio duplicado para el párrafo {idx}"));
                    continue;
                }
                edits.push(ParagraphEdit {
                    paragraph_index: idx,
                    original: original.clone(),
                    new_text,
                });
            }
            edits.sort_by_key(|e| e.paragraph_index);
            Ok(CvProposal {
                format: CvFormat::Docx,
                edits,
                body: None,
                notes,
                model_used: model,
            })
        }
        CvFormat::Latex => {
            let (resp, model): (BodyResponse, String) = client
                .chat_json(SYSTEM_PROMPT, &user)
                .map_err(|e: LlmError| CvError::Llm(e.to_string()))?;
            let mut notes = resp.notes;
            let body = resp.body.trim().to_string();
            if body.is_empty() {
                return Err(CvError::Llm(
                    "la IA no devolvió el cuerpo LaTeX (clave \"body\")".into(),
                ));
            }
            if let Err(e) = latex::sanitize_body(&body) {
                return Err(CvError::Llm(format!("propuesta LaTeX rechazada: {e}")));
            }
            let original_len = doc.body.as_deref().unwrap_or("").chars().count();
            if body.chars().count() > (original_len * 3 + 1500).max(3000) {
                notes.push("Aviso: el cuerpo propuesto es mucho más largo que el original".into());
            }
            Ok(CvProposal {
                format: CvFormat::Latex,
                edits: Vec::new(),
                body: Some(body),
                notes,
                model_used: model,
            })
        }
        CvFormat::Markdown => {
            let (resp, model): (BodyResponse, String) = client
                .chat_json(SYSTEM_PROMPT, &user)
                .map_err(|e: LlmError| CvError::Llm(e.to_string()))?;
            let content = if !resp.content.trim().is_empty() {
                resp.content.trim().to_string()
            } else {
                resp.body.trim().to_string()
            };
            if content.is_empty() {
                return Err(CvError::Llm(
                    "la IA no devolvió el contenido Markdown (clave \"content\")".into(),
                ));
            }
            Ok(CvProposal {
                format: CvFormat::Markdown,
                edits: Vec::new(),
                body: Some(content),
                notes: resp.notes,
                model_used: model,
            })
        }
    }
}

fn mock_sentence(job: &Job, filters: &SearchFilters) -> (String, String) {
    let terms = scoring_terms(filters);
    let hay = normalize_text(&format!("{} {}", job.title, truncate_chars(&job.description, 4000)));
    let mut matched: Vec<String> = terms
        .iter()
        .filter(|t| contains_term(&hay, t))
        .cloned()
        .collect();
    if matched.is_empty() {
        matched = terms;
    }
    matched.truncate(4);
    let kw = if matched.is_empty() {
        "las tecnologías y responsabilidades del aviso".to_string()
    } else {
        matched.join(", ")
    };
    let company = if job.company.trim().is_empty() {
        "su empresa".to_string()
    } else {
        job.company.trim().to_string()
    };
    let sentence = format!(
        "Enfoque para el cargo «{}» en {}: motivación y experiencia alineadas con {}.",
        job.title.trim(),
        company,
        kw
    );
    (sentence, kw)
}

/// Propuesta determinista local para `--mock-ai`.
pub fn mock_tailor(doc: &CvDocument, job: &Job, filters: &SearchFilters) -> CvProposal {
    let (sentence, kw) = mock_sentence(job, filters);
    let sentence = truncate_chars(&sentence, 420);
    let notes = vec![format!(
        "[mock-ai] Cambio simulado y determinista (sin llamar a FreeLLMAPI). Términos destacados: {kw}."
    )];
    match doc.format {
        CvFormat::Docx => {
            let indexed = doc.indexed_paragraphs();
            // Preferimos un párrafo de perfil/resumen/objetivo; si no existe, el más largo de los primeros 5.
            let profile_keys = ["perfil", "resumen", "sobre mi", "objetivo", "acerca"];
            let chosen = indexed
                .iter()
                .find(|(_, t)| {
                    let n = normalize_text(t);
                    profile_keys.iter().any(|k| n.contains(k)) && t.chars().count() >= 20
                })
                .or_else(|| {
                    indexed
                        .iter()
                        .take(5)
                        .max_by_key(|(_, t)| t.chars().count())
                });
            let mut edits = Vec::new();
            if let Some((idx, original)) = chosen {
                // Preferimos el final del párrafo (tras el último punto) para no romper el inicio.
                let base = original.trim_end();
                let new_text = format!("{base} {sentence}");
                if new_text != *original {
                    edits.push(ParagraphEdit {
                        paragraph_index: *idx,
                        original: original.to_string(),
                        new_text,
                    });
                }
            }
            CvProposal {
                format: CvFormat::Docx,
                edits,
                body: None,
                notes,
                model_used: "mock-ai".into(),
            }
        }
        CvFormat::Latex => {
            let body = doc.body.clone().unwrap_or_default();
            let suffix = format!("\n\n\\noindent {}\n", latex::escape_latex(&sentence));
            let new_body = format!("{}{}", body.trim_end(), suffix);
            CvProposal {
                format: CvFormat::Latex,
                edits: Vec::new(),
                body: Some(new_body),
                notes,
                model_used: "mock-ai".into(),
            }
        }
        CvFormat::Markdown => {
            let content = doc.extracted_text.trim_end().to_string();
            let new_content = format!("{content}\n\n**{sentence}**\n");
            CvProposal {
                format: CvFormat::Markdown,
                edits: Vec::new(),
                body: Some(new_content),
                notes,
                model_used: "mock-ai".into(),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cv::diff_lines;
    use crate::models::VerifiedModality;

    fn sample_job() -> Job {
        Job {
            id: 1,
            source: "test".into(),
            external_id: "1".into(),
            url: "https://example.com".into(),
            title: "Desarrollador Rust Backend".into(),
            company: "ACME SpA".into(),
            location: "Remoto".into(),
            portal_modality: Some("Remoto".into()),
            verified_modality: Some(VerifiedModality::RealRemote),
            remote_evidence: None,
            remote_notes: None,
            salary_raw: None,
            description: "Buscamos desarrollador Rust con PostgreSQL. 100% remoto.".into(),
            published_at: None,
            scraped_at: "2026-12-20 10:00:00".into(),
            match_score: Some(80),
            ai_summary: None,
            ai_pros: vec![],
            ai_gaps: vec![],
            draft_message: None,
            llm_model_used: None,
            status: crate::models::JobStatus::New,
            eval_status: "evaluated".into(),
            eval_error: None,
            also_seen_on: vec![],
        }
    }

    fn tmp_md() -> CvDocument {
        let dir = std::env::temp_dir().join(format!("cljr_tailor_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("base.md");
        std::fs::write(&p, "# Juan Pérez\n\nAnalista Programador con experiencia en Python y SQL.\n").unwrap();
        CvDocument::load(&p).unwrap()
    }

    #[test]
    fn mock_md_agrega_mencion_sin_inventar() {
        let doc = tmp_md();
        let mut f = SearchFilters::default();
        f.keywords = vec!["rust".into(), "programador".into()];
        let client = LlmClient::new(crate::llm::LlmConfig::default().with_mock(true)).unwrap();
        let proposal = tailor_cv(&client, &doc, &sample_job(), &f).unwrap();
        assert_eq!(proposal.model_used, "mock-ai");
        let text = proposal.proposed_text(&doc);
        assert!(text.contains("Desarrollador Rust Backend"));
        assert!(text.contains("Analista Programador con experiencia en Python y SQL."));
        assert!(text.contains("rust"));
        assert!(!proposal.is_noop(&doc));
        let diff = diff_lines(&doc.extracted_text, &text);
        assert!(diff.iter().any(|d| d.tag == "insert" && d.new.as_deref().unwrap_or("").contains("Enfoque")));
        assert!(diff.iter().any(|d| d.tag == "equal"));
        // El texto original sigue presente (no se reemplazó ni inventó nada).
        assert!(text.contains("Analista Programador con experiencia en Python y SQL."));
    }

    #[test]
    fn mock_docx_elige_parrafo_de_perfil() {
        let doc = CvDocument {
            path: "cv.docx".into(),
            format: CvFormat::Docx,
            extracted_text: "JUAN PEREZ\nPerfil Profesional\nAnalista Programador con 5 años en Python.".into(),
            paragraphs: vec![
                "JUAN PEREZ".into(),
                "Perfil Profesional".into(),
                "Analista Programador con 5 años en Python.".into(),
            ],
            preamble: None,
            body: None,
            suffix: None,
            docx_bytes: None,
        };
        let proposal = mock_tailor(&doc, &sample_job(), &SearchFilters::default());
        assert_eq!(proposal.edits.len(), 1);
        let edit = &proposal.edits[0];
        assert_eq!(edit.paragraph_index, 2);
        assert!(edit.new_text.starts_with("Analista Programador con 5 años en Python."));
        assert!(edit.new_text.contains("Desarrollador Rust Backend"));
        let text = proposal.proposed_text(&doc);
        assert!(text.contains(&edit.new_text));
    }

    #[test]
    fn mock_tex_respeta_estructura() {
        let doc = CvDocument {
            path: "cv.tex".into(),
            format: CvFormat::Latex,
            extracted_text: "\\documentclass{article}\n\\begin{document}\nHola.\n\\end{document}\n".into(),
            paragraphs: vec![],
            preamble: Some("\\documentclass{article}\n\\begin{document}".into()),
            body: Some("\nHola.\n".into()),
            suffix: Some("\\end{document}\n".into()),
            docx_bytes: None,
        };
        let proposal = mock_tailor(&doc, &sample_job(), &SearchFilters::default());
        let body = proposal.body.clone().unwrap();
        assert!(!body.contains("\\documentclass"));
        assert!(!body.contains("\\begin{document}"));
        latex::sanitize_body(&body).unwrap();
        let full = proposal.proposed_text(&doc);
        assert!(full.starts_with("\\documentclass{article}\n\\begin{document}"));
        assert!(full.trim_end().ends_with("\\end{document}"));
    }
}
