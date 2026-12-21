//! Modo `--mock-ai`: evaluación y adaptación deterministas para probar toda la GUI
//! y el flujo sin consumir cuota de FreeLLMAPI.

use crate::models::*;
use crate::normalize::normalize_text;
use crate::remote::analyze_remote;
use crate::scoring::scoring_terms;

const STOPWORDS: &[&str] = &[
    "con", "para", "por", "del", "las", "los", "una", "uno", "unos", "unas", "que", "como", "mas",
    "más", "sus", "sin", "sobre", "entre", "este", "esta", "esto", "the", "and", "for", "with",
    "junior", "senior", "semi", "sr", "jr", "ssr", "practica", "práctica", "empleo", "trabajo",
    "cargo", "empresa", "años", "anos", "experiencia", "buscamos", "requisitos", "funciones",
];

fn significant_tokens(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for t in normalize_text(text).split_whitespace() {
        if t.len() >= 3 && !STOPWORDS.contains(&t) && !out.iter().any(|x| x == t) {
            out.push(t.to_string());
        }
    }
    out
}

/// Evalúa un aviso sin IA: heurística de modalidad + score aproximado por coincidencia
/// de términos del cargo y de la búsqueda.
pub fn mock_evaluate(job: &ScrapedJob, filters: &SearchFilters) -> AiEvaluation {
    let heur = analyze_remote(job.portal_modality.as_deref(), &job.description);
    let desc_norm = normalize_text(&job.description);
    let title_norm = normalize_text(&job.title);

    // Términos objetivo: tokens significativos del título + keywords de la búsqueda.
    let mut targets: Vec<String> = significant_tokens(&job.title);
    for k in scoring_terms(filters) {
        let n = normalize_text(&k);
        if !n.is_empty() && !targets.iter().any(|t| t == &n) {
            targets.push(n);
        }
    }
    targets.truncate(10);

    let mut matched = Vec::new();
    let mut missing = Vec::new();
    for t in &targets {
        if crate::normalize::contains_term(&desc_norm, t) || crate::normalize::contains_term(&title_norm, t) {
            matched.push(t.clone());
        } else {
            missing.push(t.clone());
        }
    }

    let coverage = if targets.is_empty() { 0.0 } else { matched.len() as f64 / targets.len() as f64 };
    let mut score = 45.0 + coverage * 45.0;
    if let Some(raw) = &job.salary_raw {
        if crate::normalize::parse_salary_clp(raw).is_some() {
            score += 3.0;
        }
    }
    if filters.modality != ModalityFilter::All && filters.modality.matches(heur.modality) {
        score += 6.0;
    }
    if heur.modality == VerifiedModality::FakeRemote && filters.modality == ModalityFilter::RemoteOnly {
        // Bajo "Solo remoto real" una oferta etiquetada remota que exige presencialidad cae fuerte.
        score -= 45.0;
    }
    let match_score = (score.round() as i64).clamp(5, 98);

    let mut pros: Vec<String> = Vec::new();
    if !matched.is_empty() {
        pros.push(format!("Coincide con: {}", matched.join(", ")));
    }
    match heur.modality {
        VerifiedModality::RealRemote => pros.push("El aviso declara trabajo remoto de forma verificable".into()),
        VerifiedModality::Hybrid => pros.push("Modalidad híbrida declarada en el aviso".into()),
        VerifiedModality::Onsite => pros.push("Modalidad presencial declarada en el aviso".into()),
        VerifiedModality::FakeRemote => pros.push("El portal lo etiqueta remoto, pero el texto pide presencialidad".into()),
        VerifiedModality::Unclear => {}
    }
    if let Some(raw) = &job.salary_raw {
        if crate::normalize::parse_salary_clp(raw).is_some() {
            pros.push(format!("Sueldo informado: {raw}"));
        }
    }
    let mut gaps: Vec<String> = Vec::new();
    for m in missing.iter().take(5) {
        gaps.push(format!("El aviso menciona «{m}» y no aparece en tu búsqueda; revisa si tu CV lo respalda"));
    }
    if heur.modality == VerifiedModality::FakeRemote {
        gaps.push("Etiquetado como remoto en el portal pero exige presencialidad/hibridez".into());
    }

    let label = heur.modality.badge();
    let summary = format!(
        "[mock-ai] {} en {}. Modalidad detectada: {} ({} de {} términos del cargo coinciden). {}",
        job.title.trim(),
        if job.company.trim().is_empty() { "empresa confidencial" } else { job.company.trim() },
        label,
        matched.len(),
        targets.len(),
        if heur.evidence.is_some() {
            "Hay evidencia textual en el aviso."
        } else {
            "Sin evidencia textual concluyente."
        }
    );

    let skill_phrase = if matched.is_empty() {
        "en las tecnologías y responsabilidades descritas en el aviso".to_string()
    } else {
        format!("en {}", matched.iter().take(4).cloned().collect::<Vec<_>>().join(", "))
    };
    let draft_message = format!(
        "Hola, me interesa el cargo «{}» en {}. Cuento con experiencia {} y me gustaría aportar en su equipo. Quedo atento a su respuesta.",
        job.title.trim(),
        if job.company.trim().is_empty() { "su empresa" } else { job.company.trim() },
        skill_phrase
    );

    AiEvaluation {
        verified_modality: heur.modality,
        remote_evidence: heur.evidence.clone().unwrap_or_default(),
        remote_scope: heur.notes.clone().unwrap_or_default(),
        match_score,
        summary,
        pros,
        gaps,
        missing_keywords: missing,
        draft_message,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(desc: &str) -> ScrapedJob {
        ScrapedJob {
            source: "test".into(),
            external_id: "1".into(),
            url: "https://example.com".into(),
            title: "Desarrollador Rust Backend".into(),
            company: "ACME".into(),
            location: "Remoto".into(),
            portal_modality: Some("Remoto".into()),
            salary_raw: Some("$ 2.000.000 (Mensual)".into()),
            description: desc.into(),
            published_at: None,
        }
    }

    #[test]
    fn mock_detecta_remoto_real() {
        let mut f = SearchFilters::default();
        f.keywords = vec!["rust".into()];
        let ev = mock_evaluate(&sample("Buscamos desarrollador Rust backend. Trabajo 100% remoto desde Chile. Base de datos PostgreSQL."), &f);
        assert_eq!(ev.verified_modality, VerifiedModality::RealRemote);
        assert!(ev.remote_evidence.to_lowercase().contains("100% remoto"));
        assert!(ev.match_score >= 60, "score {}", ev.match_score);
        assert!(ev.pros.iter().any(|p| p.contains("rust")));
        assert!(!ev.draft_message.is_empty());
    }

    #[test]
    fn mock_detecta_falso_remoto_y_penaliza() {
        let mut f = SearchFilters::default();
        f.modality = ModalityFilter::RemoteOnly;
        f.keywords = vec!["rust".into()];
        let ev = mock_evaluate(&sample("Desarrollador Rust. Disponibilidad para trabajar 100% presencial en Huechuraba."), &f);
        assert_eq!(ev.verified_modality, VerifiedModality::FakeRemote);
        assert!(ev.match_score <= 50, "score {}", ev.match_score);
        assert!(ev.gaps.iter().any(|g| g.contains("remoto")));
    }
}
