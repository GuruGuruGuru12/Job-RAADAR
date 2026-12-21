//! Evaluación IA de una oferta (modalidad remota verificada, match, resumen, pros,
//! gaps, mensaje borrador) y su persistencia con reconciliación heurística.

use crate::db::Database;
use crate::llm::{LlmClient, LlmError};
use crate::models::*;
use crate::normalize::{normalize_text, truncate_chars};
use crate::remote::{heuristic_outcome, reconcile_with_ai};
use crate::scoring::{adjust_match_score, scoring_terms};
use crate::serde_util::{de_i64_opt, de_string, de_string_vec};
use serde::Deserialize;

const SYSTEM_PROMPT: &str = r#"Eres un analista experto en ofertas de empleo en Chile. Evalúa la oferta para el candidato y verifica si la modalidad "remota" es REAL, basándote estrictamente en el texto del aviso.

Responde ÚNICAMENTE con un objeto JSON válido (sin texto adicional ni cercas markdown) con estas claves:
{
  "verified_modality": "real_remote" | "fake_remote" | "hybrid" | "onsite" | "unclear",
  "remote_evidence": "cita textual LITERAL del aviso que respalda la clasificación",
  "remote_scope": "requisito de residencia/país/zona horaria si existe (ej. 'Residir en Chile', 'LATAM', 'UTC-3'), o cadena vacía",
  "match_score": <entero 0-100>,
  "summary": "resumen en 2-3 frases",
  "pros": ["fortalezas del cargo para el candidato"],
  "gaps": ["brechas o riesgos detectados"],
  "missing_keywords": ["palabras clave del aviso que conviene reforzar en el CV o postulación"],
  "draft_message": "mensaje breve de postulación en español"
}

Reglas para verified_modality:
- real_remote: el aviso permite trabajar 100% remoto o teletrabajo (aunque exija residir en Chile o cierta zona horaria; indícalo en remote_scope).
- fake_remote: el portal lo etiqueta remoto/teletrabajo/home office, pero el cuerpo exige presencialidad, asistir a oficina o días presenciales.
- hybrid: el aviso establece esquema mixto (algunos días remoto y otros presenciales) sin etiqueta remota del portal.
- onsite: el trabajo es presencial.
- unclear: el texto no permite determinarlo.

Reglas para remote_evidence:
- Debe ser una cita LITERAL, exacta y textual del aviso (cópiala tal cual, sin parafrasear, resumir ni inventar).
- Debe contener la frase que justifica la modalidad (ej. "100% remoto", "trabajo híbrido: 3 días en oficina", "disponibilidad para trabajar 100% presencial").
- Si no hay evidencia en el texto, deja remote_evidence como cadena vacía.

Reglas para match_score:
- 0-100 según la afinidad entre los términos de búsqueda del candidato y el cargo/descripción (título, tecnologías, responsabilidades, nivel).
- No inventes experiencia del candidato. Si hay poca información, usa un valor moderado.

Responde solo con el objeto JSON."#;

#[derive(Debug, Deserialize)]
struct RawEval {
    #[serde(default, alias = "verifiedModality", deserialize_with = "de_string")]
    verified_modality: String,
    #[serde(default, alias = "evidence", deserialize_with = "de_string")]
    remote_evidence: String,
    #[serde(default, alias = "remoteScope", alias = "scope", deserialize_with = "de_string")]
    remote_scope: String,
    #[serde(default, alias = "matchScore", deserialize_with = "de_i64_opt")]
    match_score: Option<i64>,
    #[serde(default, deserialize_with = "de_string")]
    summary: String,
    #[serde(default, deserialize_with = "de_string_vec")]
    pros: Vec<String>,
    #[serde(default, deserialize_with = "de_string_vec")]
    gaps: Vec<String>,
    #[serde(default, alias = "missingKeywords", deserialize_with = "de_string_vec")]
    missing_keywords: Vec<String>,
    #[serde(default, alias = "draftMessage", deserialize_with = "de_string")]
    draft_message: String,
}

/// Interpreta la modalidad devuelta por el modelo de forma tolerante.
pub fn parse_modality(raw: &str) -> VerifiedModality {
    if let Some(v) = VerifiedModality::parse(raw) {
        return v;
    }
    let n = normalize_text(raw);
    if n.is_empty() {
        return VerifiedModality::Unclear;
    }
    if n.contains("fake") || (n.contains("falso") && n.contains("remot")) {
        VerifiedModality::FakeRemote
    } else if n.contains("hibrid") || n.contains("mixt") || (n.contains("remot") && n.contains("presencial")) {
        VerifiedModality::Hybrid
    } else if (n.contains("real") && n.contains("remot"))
        || n == "remoto"
        || n == "remota"
        || n == "remote"
        || n.contains("teletrabajo")
        || n == "si remoto"
    {
        VerifiedModality::RealRemote
    } else if n.contains("presencial") || n.contains("onsite") || n.contains("on site") {
        VerifiedModality::Onsite
    } else {
        VerifiedModality::Unclear
    }
}

fn raw_into_eval(raw: RawEval) -> AiEvaluation {
    let modality = parse_modality(&raw.verified_modality);
    AiEvaluation {
        verified_modality: modality,
        remote_evidence: raw.remote_evidence.trim().to_string(),
        remote_scope: raw.remote_scope.trim().to_string(),
        match_score: raw.match_score.unwrap_or(50).clamp(0, 100),
        summary: raw.summary.trim().to_string(),
        pros: raw.pros,
        gaps: raw.gaps,
        missing_keywords: raw.missing_keywords,
        draft_message: raw.draft_message.trim().to_string(),
    }
}

/// Convierte el contenido crudo de una respuesta del modelo en `AiEvaluation`
/// (tolerante a cercas markdown, prosa, tipos variados).
pub fn parse_eval_content(content: &str) -> Result<AiEvaluation, LlmError> {
    let raw: RawEval = crate::llm::parse_json_tolerant(content)?;
    Ok(raw_into_eval(raw))
}

fn user_prompt(sc: &ScrapedJob, filters: &SearchFilters) -> String {
    let mut terms = scoring_terms(filters);
    terms.truncate(15);
    let desc = if sc.description.trim().is_empty() {
        "(sin descripción)".to_string()
    } else {
        truncate_chars(sc.description.trim(), 8000)
    };
    format!(
        "TÉRMINOS DE BÚSQUEDA DEL CANDIDATO: {}\n\nOFERTA\nPortal: {}\nTítulo: {}\nEmpresa: {}\nUbicación: {}\nModalidad según el portal (etiqueta cruda): {}\nSueldo: {}\nPublicado: {}\n\nDescripción del aviso (texto literal):\n{}",
        if terms.is_empty() { "(sin términos)".to_string() } else { terms.join(", ") },
        sc.source,
        sc.title.trim(),
        if sc.company.trim().is_empty() { "(confidencial)" } else { sc.company.trim() },
        if sc.location.trim().is_empty() { "(no informada)" } else { sc.location.trim() },
        sc.portal_modality.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or("(no indica)"),
        sc.salary_raw.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or("(no informado)"),
        sc.published_at.as_deref().unwrap_or("(no informada)"),
        desc,
    )
}

/// Evalúa una oferta con FreeLLMAPI (o con el evaluador determinista en `--mock-ai`).
/// Devuelve `(evaluación, modelo_usado)`.
pub fn evaluate_job(
    client: &LlmClient,
    sc: &ScrapedJob,
    filters: &SearchFilters,
) -> Result<(AiEvaluation, String), LlmError> {
    if client.is_mock() {
        return Ok((crate::mock::mock_evaluate(sc, filters), "mock-ai".to_string()));
    }
    let (raw, model): (RawEval, String) =
        client.chat_json(SYSTEM_PROMPT, &user_prompt(sc, filters))?;
    let mut eval = raw_into_eval(raw);
    // Si el resumen viene vacío, completamos con un texto mínimo.
    if eval.summary.trim().is_empty() {
        eval.summary = format!(
            "{} en {}. Modalidad detectada: {}.",
            sc.title.trim(),
            if sc.company.trim().is_empty() { "empresa confidencial" } else { sc.company.trim() },
            eval.verified_modality.badge()
        );
    }
    Ok((eval, model))
}

/// Reconstruye el `ScrapedJob` a partir de la fila de la base.
pub fn job_to_scraped(job: &Job) -> ScrapedJob {
    ScrapedJob {
        source: job.source.clone(),
        external_id: job.external_id.clone(),
        url: job.url.clone(),
        title: job.title.clone(),
        company: job.company.clone(),
        location: job.location.clone(),
        portal_modality: job.portal_modality.clone(),
        salary_raw: job.salary_raw.clone(),
        description: job.description.clone(),
        published_at: job.published_at.clone(),
    }
}

/// Resultado de evaluar y guardar una oferta.
#[derive(Debug, Clone)]
pub struct EvalReport {
    pub evaluated: bool,
    /// Modalidad tras la reconciliación IA/heurística (o heurística si la IA falló).
    pub modality: VerifiedModality,
    pub score: Option<i64>,
    pub model_used: Option<String>,
    /// Aviso de reconciliación (la IA respondió pero su evidencia no era válida, etc.).
    pub warning: Option<String>,
    /// Error de IA; la oferta queda `pending_eval`.
    pub error: Option<String>,
}

/// Evalúa la oferta y persiste el resultado. Si la IA falla, guarda la clasificación
/// heurística como red de seguridad y deja `eval_status = 'pending_eval'` sin
/// interrumpir el barrido.
pub fn evaluate_and_store_job(
    db: &mut Database,
    job: &Job,
    filters: &SearchFilters,
    client: &LlmClient,
) -> EvalReport {
    let sc = job_to_scraped(job);
    match evaluate_job(client, &sc, filters) {
        Ok((eval, model)) => {
            let outcome = reconcile_with_ai(&eval, sc.portal_modality.as_deref(), &sc.description);
            let score = adjust_match_score(eval.match_score, &sc.title, &sc.description, filters);
            match db.save_evaluation(
                job.id,
                &eval,
                outcome.modality,
                outcome.evidence.as_deref(),
                outcome.notes.as_deref(),
                score,
                &model,
            ) {
                Ok(()) => EvalReport {
                    evaluated: true,
                    modality: outcome.modality,
                    score: Some(score),
                    model_used: Some(model),
                    warning: outcome.warning,
                    error: None,
                },
                Err(e) => EvalReport {
                    evaluated: false,
                    modality: outcome.modality,
                    score: None,
                    model_used: None,
                    warning: None,
                    error: Some(format!("no se pudo guardar la evaluación: {e}")),
                },
            }
        }
        Err(e) => {
            let heur = heuristic_outcome(sc.portal_modality.as_deref(), &sc.description);
            let err_text = e.to_string();
            let _ = db.save_failed_evaluation(
                job.id,
                Some(heur.modality),
                heur.evidence.as_deref(),
                heur.notes.as_deref(),
                &err_text,
            );
            EvalReport {
                evaluated: false,
                modality: heur.modality,
                score: None,
                model_used: None,
                warning: None,
                error: Some(err_text),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::LlmConfig;

    #[test]
    fn parsea_respuesta_con_cercas_y_tipos_variados() {
        let raw = r#"Aquí tienes el análisis:
```json
{
  "verified_modality": "Real Remote",
  "remote_evidence": "Trabajo 100% remoto desde Chile",
  "remote_scope": "Residir en Chile (UTC-3)",
  "match_score": "87",
  "summary": "Buen encaje.",
  "pros": "Rust, PostgreSQL, Remoto",
  "gaps": ["Kubernetes"],
  "missing_keywords": "k8s",
  "draft_message": "Hola, me interesa..."
}
```
"#;
        let ev = parse_eval_content(raw).unwrap();
        assert_eq!(ev.verified_modality, VerifiedModality::RealRemote);
        assert_eq!(ev.match_score, 87);
        assert_eq!(ev.pros, vec!["Rust", "PostgreSQL", "Remoto"]);
        assert_eq!(ev.gaps, vec!["Kubernetes"]);
        assert_eq!(ev.missing_keywords, vec!["k8s"]);
        assert_eq!(ev.remote_scope, "Residir en Chile (UTC-3)");
    }

    #[test]
    fn parsea_variantes_de_modalidad() {
        assert_eq!(parse_modality("fake_remote"), VerifiedModality::FakeRemote);
        assert_eq!(parse_modality("Falso remoto"), VerifiedModality::FakeRemote);
        assert_eq!(parse_modality("Híbrido"), VerifiedModality::Hybrid);
        assert_eq!(parse_modality("remoto real"), VerifiedModality::RealRemote);
        assert_eq!(parse_modality("Presencial"), VerifiedModality::Onsite);
        assert_eq!(parse_modality("vaya usted a saber"), VerifiedModality::Unclear);
        assert_eq!(parse_modality(""), VerifiedModality::Unclear);
    }

    #[test]
    fn flujo_mock_evalua_y_guarda() {
        let mut db = Database::open_in_memory().unwrap();
        let sc = ScrapedJob {
            source: "computrabajo".into(),
            external_id: "1".into(),
            url: "https://example.com/1".into(),
            title: "Desarrollador Rust Backend".into(),
            company: "ACME SpA".into(),
            location: "Remoto".into(),
            portal_modality: Some("Remoto".into()),
            salary_raw: Some("$ 2.000.000 (Mensual)".into()),
            description: "Buscamos desarrollador Rust con PostgreSQL. Trabajo 100% remoto, candidatos deben residir en Chile. Zona horaria UTC-3.".into(),
            published_at: Some("2026-12-18".into()),
        };
        let out = db.insert_or_merge(&sc).unwrap();
        let id = out.id();
        let mut filters = SearchFilters::default();
        filters.keywords = vec!["rust".into()];
        let client = LlmClient::new(LlmConfig::default().with_mock(true)).unwrap();
        let job = db.get_job(id).unwrap().unwrap();
        let report = evaluate_and_store_job(&mut db, &job, &filters, &client);
        assert!(report.evaluated, "{:?}", report.error);
        assert_eq!(report.modality, VerifiedModality::RealRemote);
        assert_eq!(report.model_used.as_deref(), Some("mock-ai"));
        let saved = db.get_job(id).unwrap().unwrap();
        assert_eq!(saved.eval_status, "evaluated");
        assert_eq!(saved.verified_modality, Some(VerifiedModality::RealRemote));
        let ev = saved.remote_evidence.unwrap();
        assert!(ev.to_lowercase().contains("100% remoto"));
        let notes = saved.remote_notes.unwrap();
        assert!(notes.contains("Chile") || notes.contains("UTC-3"), "{notes}");
        assert!(saved.match_score.unwrap() >= 60);
        assert!(!saved.ai_pros.is_empty());
    }

    #[test]
    fn ia_caida_deja_pending_sin_panico() {
        let mut db = Database::open_in_memory().unwrap();
        let sc = ScrapedJob {
            source: "computrabajo".into(),
            external_id: "2".into(),
            url: "https://example.com/2".into(),
            title: "Desarrollador Rust".into(),
            company: "ACME SpA".into(),
            location: "Santiago".into(),
            portal_modality: Some("Remoto".into()),
            salary_raw: None,
            description: "Disponibilidad para trabajar 100% presencial en Huechuraba.".into(),
            published_at: None,
        };
        let id = db.insert_or_merge(&sc).unwrap().id();
        let mut cfg = LlmConfig::default();
        cfg.base_url = "http://127.0.0.1:1/v1".into();
        cfg.max_retries = 0;
        cfg.timeout_secs = 3;
        let client = LlmClient::new(cfg).unwrap();
        let job = db.get_job(id).unwrap().unwrap();
        let report = evaluate_and_store_job(&mut db, &job, &SearchFilters::default(), &client);
        assert!(!report.evaluated);
        assert!(report.error.is_some());
        // La heurística detectó falso remoto como red de seguridad.
        assert_eq!(report.modality, VerifiedModality::FakeRemote);
        let saved = db.get_job(id).unwrap().unwrap();
        assert_eq!(saved.eval_status, "pending_eval");
        assert_eq!(saved.verified_modality, Some(VerifiedModality::FakeRemote));
        assert!(saved.eval_error.is_some());
        assert_eq!(db.pending_jobs().unwrap().len(), 1);
    }
}
