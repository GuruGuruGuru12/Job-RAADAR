//! Deduplicación entre portales por hash exacto y similitud título + empresa + ciudad.

use crate::normalize::{normalize_company, normalize_text};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

/// Registro mínimo para comparar duplicados.
#[derive(Debug, Clone)]
pub struct DedupeRecord {
    pub id: i64,
    pub title: String,
    pub company: String,
    pub location: String,
}

/// Ciudad / zona simplificada a partir de la ubicación (primer segmento antes de coma).
pub fn city_of(location: &str) -> String {
    let first = location.split([',', '|', '/', '(']).next().unwrap_or(location);
    let norm = normalize_text(first);
    if norm.is_empty() {
        normalize_text(location)
    } else {
        norm
    }
}

/// Hash estable de `título + empresa + ciudad` normalizados.
pub fn dedupe_hash(title: &str, company: &str, location: &str) -> String {
    let key = format!(
        "{}|{}|{}",
        normalize_text(title),
        normalize_company(company),
        city_of(location)
    );
    let mut hasher = Sha256::new();
    hasher.update(key.as_bytes());
    format!("{:x}", hasher.finalize())
}

fn stopwords() -> HashSet<&'static str> {
    [
        "de", "la", "el", "en", "y", "para", "con", "por", "a", "los", "las", "un", "una", "del",
        "al", "o", "se", "que", "the", "and", "for", "of", "to", "in",
    ]
    .into_iter()
    .collect()
}

fn title_tokens(title: &str) -> HashSet<String> {
    let sw = stopwords();
    normalize_text(title)
        .split_whitespace()
        .filter(|t| t.len() >= 2 && !sw.contains(*t))
        .map(|t| t.to_string())
        .collect()
}

/// Jaccard de tokens de dos títulos.
pub fn token_jaccard(a: &str, b: &str) -> f64 {
    let ta = title_tokens(a);
    let tb = title_tokens(b);
    if ta.is_empty() || tb.is_empty() {
        return 0.0;
    }
    let inter = ta.intersection(&tb).count() as f64;
    let union = ta.union(&tb).count() as f64;
    inter / union
}

/// Jaro-Winkler sobre títulos normalizados.
pub fn title_jaro_winkler(a: &str, b: &str) -> f64 {
    let na = normalize_text(a);
    let nb = normalize_text(b);
    if na.is_empty() || nb.is_empty() {
        return 0.0;
    }
    strsim::jaro_winkler(&na, &nb)
}

/// Similitud combinada de título en [0, 1].
pub fn title_similarity(a: &str, b: &str) -> f64 {
    title_jaro_winkler(a, b).max(token_jaccard(a, b))
}

/// Decide si dos avisos son el mismo puesto.
pub fn is_duplicate(
    a_title: &str,
    a_company: &str,
    a_location: &str,
    b_title: &str,
    b_company: &str,
    b_location: &str,
) -> bool {
    let nt_a = normalize_text(a_title);
    let nt_b = normalize_text(b_title);
    if nt_a.is_empty() || nt_b.is_empty() {
        return false;
    }
    let ca = normalize_company(a_company);
    let cb = normalize_company(b_company);
    let city_a = city_of(a_location);
    let city_b = city_of(b_location);
    let same_city = city_a == city_b || city_a.is_empty() || city_b.is_empty();

    // Hash exacto (mismo título, empresa y ciudad normalizados).
    if nt_a == nt_b && ca == cb && city_a == city_b {
        return true;
    }

    if ca.is_empty() || cb.is_empty() {
        // Sin empresa comparable (confidencial): solo el mismo título exacto en la misma ciudad.
        return nt_a == nt_b && !city_a.is_empty() && city_a == city_b;
    }
    if ca != cb {
        return false;
    }

    if !same_city {
        // Misma empresa y título casi idéntico, pero ciudades distintas: puestos distintos.
        return false;
    }

    let jw = title_jaro_winkler(a_title, b_title);
    let jac = token_jaccard(a_title, b_title);
    if jw >= 0.90 || jac >= 0.75 {
        return true;
    }
    // Un título contenido en el otro (ej. "Analista Programador" vs "Analista Programador Backend").
    let contained = |long: &str, short: &str| -> bool {
        long.len() > short.len() + 4 && short.len() >= 12 && long.contains(short)
    };
    contained(&nt_a, &nt_b) || contained(&nt_b, &nt_a)
}

/// Busca un registro duplicado en una lista de candidatos.
pub fn find_duplicate<'a>(
    records: &'a [DedupeRecord],
    title: &str,
    company: &str,
    location: &str,
) -> Option<&'a DedupeRecord> {
    records.iter().find(|r| {
        is_duplicate(
            &r.title, &r.company, &r.location, title, company, location,
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_estable_entre_portales() {
        let a = dedupe_hash("Analista Programador", "Forum Servicios Financieros S.A.", "Las Condes, Región Metropolitana");
        let b = dedupe_hash("analista  programador", "Forum Servicios Financieros SpA", "Las Condes, RM");
        assert_eq!(a, b);
        let c = dedupe_hash("Analista Programador", "Forum Servicios Financieros S.A.", "Valparaíso");
        assert_ne!(a, c);
    }

    #[test]
    fn duplicado_por_similitud() {
        // Mismo cargo en dos portales, empresa con distinta forma legal y misma ciudad.
        assert!(is_duplicate(
            "Analista Programador",
            "Forum Servicios Financieros S.A.",
            "Las Condes, Región Metropolitana",
            "Analista Programador",
            "Forum Servicios Financieros",
            "Las Condes",
        ));
        // Título con sufijo adicional.
        assert!(is_duplicate(
            "Desarrollador Full Stack Java Angular",
            "BC Tecnología",
            "Santiago Centro",
            "Desarrollador Full Stack Java Angular Integraciones ERP Rex",
            "BC Tecnología SpA",
            "Santiago Centro",
        ));
        // Misma empresa, distinta ciudad -> no duplicado.
        assert!(!is_duplicate(
            "Analista Programador",
            "BC Tecnología",
            "Santiago",
            "Analista Programador",
            "BC Tecnología",
            "Concepción",
        ));
        // Distinta empresa -> no duplicado.
        assert!(!is_duplicate(
            "Analista Programador",
            "Empresa Uno",
            "Santiago",
            "Analista Programador",
            "Empresa Dos",
            "Santiago",
        ));
        // Sin empresa: solo título exacto y misma ciudad.
        assert!(is_duplicate("Programador de Obra", "", "Antofagasta", "Programador de Obra", "Confidencial", "Antofagasta"));
        assert!(!is_duplicate("Programador de Obra", "", "Antofagasta", "Programador de Obra", "Otra", "Calama"));
    }

    #[test]
    fn ciudad() {
        assert_eq!(city_of("Las Condes, Región Metropolitana"), "las condes");
        assert_eq!(city_of("Santiago Centro, R.Metropolitana"), "santiago centro");
        assert_eq!(city_of(""), "");
    }
}
