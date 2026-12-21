//! Prefiltros duros del barrido y ajuste determinista del `match_score`.

use crate::models::*;
use crate::normalize::{contains_term, normalize_company, normalize_text, parse_salary_clp};

/// `true` si el texto normalizado contiene el término.
fn text_has(text: &str, term: &str) -> bool {
    contains_term(text, term)
}

/// Aplica los filtros duros: empresa en blacklist, exclusiones, inclusiones,
/// sueldo mínimo y ubicación. Devuelve `Err(motivo)` si el aviso se descarta.
pub fn prefilter(job: &ScrapedJob, filters: &SearchFilters) -> Result<(), String> {
    if job.title.trim().is_empty() {
        return Err("aviso sin título".to_string());
    }
    let title_norm = normalize_text(&job.title);
    let desc_norm = normalize_text(&job.description);
    let company_norm = normalize_company(&job.company);

    for blocked in &filters.blacklist_companies {
        let b = normalize_company(blocked);
        if !b.is_empty() && contains_term(&company_norm, &b) {
            return Err(format!("empresa en blacklist: {blocked}"));
        }
    }
    for term in &filters.exclude_terms {
        if text_has(&title_norm, term) || text_has(&desc_norm, term) {
            return Err(format!("contiene término excluido: {term}"));
        }
    }
    if !filters.include_terms.is_empty() {
        let any = filters
            .include_terms
            .iter()
            .any(|t| text_has(&title_norm, t) || text_has(&desc_norm, t));
        if !any {
            return Err("no contiene ninguno de los términos de inclusión".to_string());
        }
    }
    if let Some(min) = filters.min_salary {
        if let Some(salary) = job.salary_raw.as_deref().and_then(parse_salary_clp) {
            if salary < min {
                return Err(format!("sueldo bajo el mínimo (${salary} < ${min})"));
            }
        }
        // Sueldo no informado o no parseable: no se descarta (se muestra "sueldo no informado").
    }
    if let Some(loc) = filters.location.as_deref().map(str::trim).filter(|l| !l.is_empty()) {
        let loc_norm = normalize_text(loc);
        let job_loc_norm = normalize_text(&job.location);
        let remote_ok = ["remoto", "remote", "teletrabajo", "home office", "toda chile", "chile"]
            .iter()
            .any(|k| loc_norm == *k);
        if !remote_ok {
            let parts: Vec<String> = loc_norm
                .split_whitespace()
                .filter(|w| w.len() >= 3)
                .map(|w| w.to_string())
                .collect();
            let in_location = text_has(&job_loc_norm, &loc_norm)
                || (!parts.is_empty() && parts.iter().all(|p| text_has(&job_loc_norm, p)));
            let location_missing = job_loc_norm.is_empty();
            let in_description = location_missing && text_has(&desc_norm, &loc_norm);
            if !(in_location || in_description) {
                return Err(format!("ubicación '{}' no coincide con '{}'", loc, job.location));
            }
        }
    }
    Ok(())
}

/// Keywords (roles) que se buscan y que otorgan bono de score. Si `keywords` está vacío,
/// se usan `include_terms`.
pub fn scoring_terms(filters: &SearchFilters) -> Vec<String> {
    let mut terms: Vec<String> = Vec::new();
    for t in filters.keywords.iter().chain(filters.include_terms.iter()) {
        let t = t.trim();
        if !t.is_empty() && !terms.iter().any(|x| x.eq_ignore_ascii_case(t)) {
            terms.push(t.to_string());
        }
    }
    terms
}

/// Devuelve `(coincidentes, faltantes)` de una lista de términos contra un texto.
pub fn term_hits(text: &str, terms: &[String]) -> (Vec<String>, Vec<String>) {
    let norm = normalize_text(text);
    let mut hits = Vec::new();
    let mut missing = Vec::new();
    for t in terms {
        if contains_term(&norm, t) {
            hits.push(t.clone());
        } else {
            missing.push(t.clone());
        }
    }
    (hits, missing)
}

/// `match_score` final: score IA + bono determinista por keywords del usuario
/// presentes en el título (máx +12) y en la descripción (máx +4). Acotado a 0..=100.
pub fn adjust_match_score(ai_score: i64, title: &str, description: &str, filters: &SearchFilters) -> i64 {
    let terms = scoring_terms(filters);
    let title_norm = normalize_text(title);
    let desc_norm = normalize_text(description);
    let mut bonus = 0i64;
    let mut title_bonus = 0i64;
    let mut desc_bonus = 0i64;
    for t in &terms {
        if contains_term(&title_norm, t) {
            title_bonus = (title_bonus + 4).min(12);
        } else if contains_term(&desc_norm, t) {
            desc_bonus = (desc_bonus + 1).min(4);
        }
    }
    bonus += title_bonus + desc_bonus;
    for t in &filters.exclude_terms {
        if contains_term(&title_norm, t) || contains_term(&desc_norm, t) {
            bonus -= 8;
        }
    }
    (ai_score + bonus).clamp(0, 100)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(title: &str, company: &str, location: &str, salary: Option<&str>, desc: &str) -> ScrapedJob {
        ScrapedJob {
            source: "test".into(),
            external_id: "1".into(),
            url: String::new(),
            title: title.into(),
            company: company.into(),
            location: location.into(),
            portal_modality: Some("Remoto".into()),
            salary_raw: salary.map(str::to_string),
            description: desc.into(),
            published_at: None,
        }
    }

    #[test]
    fn blacklist_exclusion_e_inclusion() {
        let mut f = SearchFilters::default();
        f.blacklist_companies = vec!["ACME SpA".into()];
        f.exclude_terms = vec!["ventas".into()];
        f.include_terms = vec!["rust".into()];

        assert!(prefilter(&job("Dev Rust", "ACME S.A.", "Santiago", None, "Rust y SQL"), &f).is_err());
        assert!(prefilter(&job("Dev Rust", "Otra", "Santiago", None, "Rust para ventas"), &f).is_err());
        assert!(prefilter(&job("Dev Python", "Otra", "Santiago", None, "Python y SQL"), &f).is_err());
        assert!(prefilter(&job("Dev Rust", "Otra", "Santiago", None, "Rust y SQL"), &f).is_ok());
    }

    #[test]
    fn sueldo_minimo_y_ubicacion() {
        let mut f = SearchFilters::default();
        f.min_salary = Some(1_500_000);
        f.location = Some("Las Condes".into());
        assert!(prefilter(&job("Dev", "X", "Las Condes, RM", Some("$ 1.200.000 (Mensual)"), ""), &f).is_err());
        assert!(prefilter(&job("Dev", "X", "Las Condes, RM", Some("$ 1.800.000 (Mensual)"), ""), &f).is_ok());
        // Sueldo no informado no se descarta.
        assert!(prefilter(&job("Dev", "X", "Las Condes, RM", None, ""), &f).is_ok());
        // Ubicación distinta.
        assert!(prefilter(&job("Dev", "X", "Valparaíso", None, ""), &f).is_err());
        f.location = Some("remoto".into());
        assert!(prefilter(&job("Dev", "X", "Valparaíso", None, ""), &f).is_ok());
    }

    #[test]
    fn bono_de_score_por_keywords() {
        let mut f = SearchFilters::default();
        f.keywords = vec!["programador".into(), "rust".into()];
        assert_eq!(adjust_match_score(70, "Programador Rust Senior", "Rust y SQL", &f), 78);
        assert_eq!(adjust_match_score(70, "Analista", "programador con rust", &f), 72);
        assert_eq!(adjust_match_score(98, "Programador Rust", "Rust", &f), 100);
        assert_eq!(adjust_match_score(5, "Analista", "ventas", &f), 5);
    }
}
