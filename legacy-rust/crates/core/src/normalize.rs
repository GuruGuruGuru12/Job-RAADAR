//! Normalización de texto, empresas, sueldos y etiquetas de modalidad.

use regex::Regex;
use std::sync::OnceLock;

/// Quita tildes/diacríticos del español y pasa a minúsculas.
pub fn strip_accents_lower(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        let lower = ch.to_lowercase().next().unwrap_or(ch);
        let mapped = match lower {
            'á' | 'à' | 'ä' | 'â' | 'ã' | 'å' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' | 'õ' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            'ñ' => 'n',
            'ç' => 'c',
            _ => lower,
        };
        out.push(mapped);
    }
    out
}

/// Minúsculas, sin tildes, solo alfanumérico separado por un espacio.
pub fn normalize_text(s: &str) -> String {
    let lower = strip_accents_lower(s);
    let mut out = String::with_capacity(lower.len());
    let mut last_space = true;
    for ch in lower.chars() {
        if ch.is_alphanumeric() {
            out.push(ch);
            last_space = false;
        } else if !last_space {
            out.push(' ');
            last_space = true;
        }
    }
    out.trim().to_string()
}

const LEGAL_SUFFIXES: &[&str] = &[
    "sa", "s", "a", "spa", "ltda", "limitada", "eirl", "cia", "compania", "de", "y", "del",
    "la", "el", "chile",
];

/// Normaliza el nombre de una empresa quitando formas legales (S.A., SpA, Ltda...).
/// Las empresas "Confidencial" quedan como cadena vacía (sin empresa identificable).
pub fn normalize_company(s: &str) -> String {
    let norm = normalize_text(s);
    if norm.is_empty() {
        return String::new();
    }
    let tokens: Vec<&str> = norm.split_whitespace().collect();
    let filtered: Vec<&str> = tokens
        .iter()
        .copied()
        .filter(|t| !LEGAL_SUFFIXES.contains(t))
        .collect();
    let joined = if filtered.is_empty() {
        norm
    } else {
        filtered.join(" ")
    };
    if joined == "confidencial" || joined == "empresa confidencial" {
        String::new()
    } else {
        joined
    }
}

/// Slug para URLs de búsqueda: "Analista Programador" -> "analista-programador".
pub fn slugify(s: &str) -> String {
    normalize_text(s).replace(' ', "-")
}

/// Tokens normalizados (sin stopwords cortas).
pub fn tokens(s: &str) -> Vec<String> {
    normalize_text(s)
        .split_whitespace()
        .filter(|t| t.len() >= 2)
        .map(|t| t.to_string())
        .collect()
}

fn token_matches(hay: &str, needle: &str) -> bool {
    if hay == needle {
        return true;
    }
    // Coincidencia por prefijo para plurales/género (>= 4 letras): "programador" ~ "programadores".
    needle.len() >= 4 && hay.starts_with(needle) && hay.len() <= needle.len() + 3
}

/// `true` si `term` (texto libre) aparece en `haystack` ya normalizado.
/// Compara por tokens; los términos multi-palabra deben aparecer como secuencia.
pub fn contains_term(haystack_norm: &str, term: &str) -> bool {
    let needle = normalize_text(term);
    if needle.is_empty() {
        return false;
    }
    let hay: Vec<&str> = haystack_norm.split_whitespace().collect();
    let nt: Vec<&str> = needle.split_whitespace().collect();
    if nt.is_empty() || nt.len() > hay.len() {
        return false;
    }
    hay.windows(nt.len()).any(|w| {
        w.iter()
            .zip(nt.iter())
            .all(|(h, n)| token_matches(h, n))
    })
}

/// `true` si `haystack` contiene `needle` de forma literal ignorando mayúsculas,
/// tildes y espacios múltiples (para validar `remote_evidence`).
pub fn literal_contains(haystack: &str, needle: &str) -> bool {
    let n = normalize_text(needle);
    if n.is_empty() {
        return false;
    }
    let h = normalize_text(haystack);
    h.contains(&n)
}

/// Busca la oración (o línea) literal del texto original que contiene la primera
/// coincidencia de alguno de los términos dados (comparación normalizada).
pub fn find_sentence_with(text: &str, terms: &[&str]) -> Option<String> {
    // Partimos por saltos de línea y por punto seguido de espacio.
    let mut sentences: Vec<(usize, usize)> = Vec::new();
    let bytes = text.as_bytes();
    let mut start = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        let ch = text[i..].chars().next().unwrap();
        let len = ch.len_utf8();
        let is_break = ch == '\n' || ch == '\r' || ch == '•';
        let dot_break = ch == '.' && text[i + len..].chars().next().map(|c| c.is_whitespace()).unwrap_or(true);
        if is_break || dot_break {
            let end = if dot_break { i + len } else { i };
            if end > start {
                sentences.push((start, end));
            }
            start = i + len;
        }
        i += len;
    }
    if start < bytes.len() {
        sentences.push((start, bytes.len()));
    }
    for (s, e) in sentences {
        let piece = text[s..e].trim();
        if piece.is_empty() {
            continue;
        }
        let norm = normalize_text(piece);
        if terms.iter().any(|t| contains_term(&norm, t)) {
            return Some(truncate_chars(piece, 280));
        }
    }
    None
}

pub fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        let mut t: String = s.chars().take(max.saturating_sub(1)).collect();
        t.push('…');
        t
    }
}

/// Modalidad tal como la etiqueta el portal (sin verificar).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PortalModality {
    Remote,
    Hybrid,
    Onsite,
    Unknown,
}

/// Clasifica la etiqueta cruda del portal.
pub fn classify_portal_modality(raw: Option<&str>) -> PortalModality {
    let Some(raw) = raw else {
        return PortalModality::Unknown;
    };
    let n = normalize_text(raw);
    if n.is_empty() {
        return PortalModality::Unknown;
    }
    let remote = ["remoto", "remota", "teletrabajo", "home office", "remote", "distancia"]
        .iter()
        .any(|t| n.contains(t));
    let onsite = ["presencial"].iter().any(|t| n.contains(t));
    let hybrid = ["hibrido", "hibrida", "mixto", "parcial"].iter().any(|t| n.contains(t));
    if hybrid || (remote && onsite) {
        PortalModality::Hybrid
    } else if remote {
        PortalModality::Remote
    } else if onsite {
        PortalModality::Onsite
    } else {
        PortalModality::Unknown
    }
}

/// `true` si la etiqueta del portal afirma que el cargo es remoto (incluye "presencial y remoto").
pub fn portal_looks_remote(raw: Option<&str>) -> bool {
    matches!(
        classify_portal_modality(raw),
        PortalModality::Remote | PortalModality::Hybrid
    )
}

fn re_salary() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)\s*(millones|millon|mm|m|k)?\b").unwrap()
    })
}

/// Parsea un sueldo crudo a CLP mensual aproximado. Devuelve `None` si no es CLP,
/// es "a convenir", es por hora o no se puede interpretar.
/// Para rangos usa el límite inferior (criterio conservador).
pub fn parse_salary_clp(raw: &str) -> Option<u64> {
    let low = strip_accents_lower(raw);
    if low.trim().is_empty() {
        return None;
    }
    // Otras monedas/unidades: no comparables con CLP mensual.
    let other_currency = ["usd", "u$s", "dolar", "dolares", "eur", "euro", "uf", "utm", "sml"];
    if other_currency.iter().any(|c| contains_token(&low, c)) {
        return None;
    }
    if low.contains("hora") || low.contains("hour") {
        return None;
    }
    let caps = re_salary().captures(&low)?;
    let num_raw = caps.get(1)?.as_str();
    let suffix = caps.get(2).map(|m| m.as_str()).unwrap_or("");

    let value_f = if num_raw.contains('.') && num_raw.contains(',') {
        // 1.800.000,00 -> formato CLP
        num_raw.replace('.', "").replace(',', ".").parse::<f64>().ok()?
    } else if regex_thousands(num_raw) {
        // 1.800.000 -> miles con punto
        num_raw.replace('.', "").parse::<f64>().ok()?
    } else {
        // 1,2 / 1.2 / 1800000
        num_raw.replace(',', ".").parse::<f64>().ok()?
    };

    let multiplier: f64 = match suffix {
        "millones" | "millon" | "mm" => 1_000_000.0,
        "m" => 1_000_000.0,
        "k" => 1_000.0,
        _ => 1.0,
    };
    let mut value = value_f * multiplier;
    if suffix.is_empty() && value < 1000.0 {
        return None;
    }
    if low.contains("anual") || low.contains("al ano") || low.contains("por ano") || low.contains("/ano") {
        value /= 12.0;
    } else if low.contains("semanal") || low.contains("por semana") {
        value *= 4.0;
    }
    if value < 50_000.0 {
        return None;
    }
    Some(value.round() as u64)
}

fn regex_thousands(s: &str) -> bool {
    // "1.800.000" o "1800.000": puntos separando grupos de exactamente 3 dígitos.
    let parts: Vec<&str> = s.split('.').collect();
    parts.len() >= 2 && parts[0].len() >= 1 && parts[1..].iter().all(|p| p.len() == 3)
}

fn contains_token(low: &str, token: &str) -> bool {
    low.split(|c: char| !c.is_alphanumeric())
        .any(|t| t == token)
}

fn fold_accents(s: &str) -> String {
    s.chars()
        .map(|ch| match ch {
            'á' | 'à' | 'ä' | 'â' | 'ã' | 'å' | 'Á' | 'À' | 'Ä' | 'Â' | 'Ã' | 'Å' => 'a',
            'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' | 'õ' | 'Ó' | 'Ò' | 'Ö' | 'Ô' | 'Õ' => 'o',
            'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => 'u',
            'ñ' | 'Ñ' => 'n',
            'ç' | 'Ç' => 'c',
            other => other,
        })
        .collect()
}

/// Deja solo caracteres ASCII seguros para un nombre de archivo (conserva mayúsculas).
pub fn sanitize_filename_component(s: &str) -> String {
    let mut out = String::new();
    let mut last_sep = false;
    for ch in fold_accents(s).trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            last_sep = false;
        } else if !last_sep && !out.is_empty() {
            out.push('_');
            last_sep = true;
        }
    }
    let trimmed = out.trim_matches('_').to_string();
    let limited: String = trimmed.chars().take(48).collect();
    if limited.is_empty() {
        "Empresa".to_string()
    } else {
        limited
    }
}

/// Fecha/hora local actual en formato ISO sencillo para SQLite.
pub fn now_local_iso() -> String {
    chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

/// Fecha local de hoy `YYYYMMDD` para nombres de archivo.
pub fn today_compact() -> String {
    chrono::Local::now().format("%Y%m%d").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normaliza_tildes_y_puntuacion() {
        assert_eq!(normalize_text("  Analista   Programador – Ñuñoa, S.A. "), "analista programador nunoa s a");
        assert_eq!(normalize_company("Forum Servicios Financieros S.A."), "forum servicios financieros");
        assert_eq!(normalize_company("BC Tecnología SpA"), "bc tecnologia");
    }

    #[test]
    fn contains_term_por_tokens() {
        let hay = normalize_text("Buscamos Desarrolladores Backend con Python y SQL");
        assert!(contains_term(&hay, "desarrollador"));
        assert!(contains_term(&hay, "python"));
        assert!(contains_term(&hay, "backend"));
        assert!(contains_term(&hay, "python y sql"));
        assert!(!contains_term(&hay, "java"));
        assert!(!contains_term(&hay, "react"));
        assert!(!contains_term(&hay, ""));
    }

    #[test]
    fn sueldos_clp() {
        assert_eq!(parse_salary_clp("$ 1.800.000,00 (Mensual)"), Some(1_800_000));
        assert_eq!(parse_salary_clp("Salario: $1.200.000 - $1.500.000"), Some(1_200_000));
        assert_eq!(parse_salary_clp("Sueldo $1.2M mensual"), Some(1_200_000));
        assert_eq!(parse_salary_clp("1,2 millones"), Some(1_200_000));
        assert_eq!(parse_salary_clp("Sueldo anual $24.000.000"), Some(2_000_000));
        assert_eq!(parse_salary_clp("A convenir"), None);
        assert_eq!(parse_salary_clp("UF 50"), None);
        assert_eq!(parse_salary_clp("USD 3000"), None);
        assert_eq!(parse_salary_clp("$8.000 por hora"), None);
    }

    #[test]
    fn modalidad_portal() {
        assert_eq!(classify_portal_modality(Some("Remoto")), PortalModality::Remote);
        assert_eq!(classify_portal_modality(Some("Híbrido")), PortalModality::Hybrid);
        assert_eq!(classify_portal_modality(Some("Presencial y remoto")), PortalModality::Hybrid);
        assert_eq!(classify_portal_modality(Some("Presencial")), PortalModality::Onsite);
        assert_eq!(classify_portal_modality(Some("Full-time")), PortalModality::Unknown);
        assert_eq!(classify_portal_modality(None), PortalModality::Unknown);
    }

    #[test]
    fn evidencia_literal() {
        assert!(literal_contains("Buscamos un Desarrollador 100% REMOTO en Chile.", "100% remoto en chile"));
        assert!(!literal_contains("Trabajo presencial en Santiago", "100% remoto"));
        let s = find_sentence_with("Requisitos:\n- Experiencia en Rust.\n- Disponibilidad para trabajar 100% presencial en Huechuraba.", &["presencial"]).unwrap();
        assert!(s.contains("100% presencial"));
    }

    #[test]
    fn slug_y_filename() {
        assert_eq!(slugify("Analista Programador"), "analista-programador");
        assert_eq!(sanitize_filename_component("BC Tecnología / S.A."), "BC_Tecnologia_S_A");
    }
}
