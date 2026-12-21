//! Utilidades de parseo compartidas: limpieza de texto, HTML→texto, entidades,
//! fechas en español y URLs.

use cl_job_radar_core::{ScrapedJob, SearchQuery};

/// Colapsa todos los espacios en blanco (incluidos saltos de línea) a un espacio.
pub fn clean_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Normaliza un bloque de texto preservando saltos de línea (colapsa espacios por
/// línea y evita líneas vacías repetidas).
pub fn normalize_block(s: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    for line in s.lines() {
        let l = clean_ws(line);
        if l.is_empty() {
            if !lines.is_empty() && lines.last().map(|x| !x.is_empty()).unwrap_or(false) {
                lines.push(String::new());
            }
        } else {
            lines.push(l);
        }
    }
    while lines.last().map(|l| l.is_empty()).unwrap_or(false) {
        lines.pop();
    }
    lines.join("\n").trim().to_string()
}

fn ensure_newline(out: &mut String) {
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
}

fn named_entity(name: &str) -> Option<char> {
    Some(match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => ' ',
        "aacute" => 'á',
        "eacute" => 'é',
        "iacute" => 'í',
        "oacute" => 'ó',
        "uacute" => 'ú',
        "Aacute" => 'Á',
        "Eacute" => 'É',
        "Iacute" => 'Í',
        "Oacute" => 'Ó',
        "Uacute" => 'Ú',
        "ntilde" => 'ñ',
        "Ntilde" => 'Ñ',
        "uuml" => 'ü',
        "Uuml" => 'Ü',
        "iexcl" => '¡',
        "iquest" => '¿',
        "laquo" => '«',
        "raquo" => '»',
        "ordf" => 'ª',
        "ordm" => 'º',
        "deg" => '°',
        "middot" => '·',
        "bull" => '•',
        "hellip" => '…',
        "mdash" => '—',
        "ndash" => '–',
        "euro" => '€',
        "copy" => '©',
        "reg" => '®',
        "times" => '×',
        "aacute;" => 'á',
        _ => return None,
    })
}

/// Decodifica entidades HTML nombradas comunes y numéricas (`&#123;`, `&#x1f4aa;`).
pub fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(rel_end) = s[i + 1..].find(';') {
                if rel_end <= 12 {
                    let ent = &s[i + 1..i + 1 + rel_end];
                    let decoded: Option<char> = if let Some(hex) = ent.strip_prefix("#x").or_else(|| ent.strip_prefix("#X")) {
                        u32::from_str_radix(hex, 16).ok().and_then(char::from_u32)
                    } else if let Some(dec) = ent.strip_prefix('#') {
                        dec.parse::<u32>().ok().and_then(char::from_u32)
                    } else {
                        named_entity(ent)
                    };
                    if let Some(ch) = decoded {
                        out.push(ch);
                        i = i + 1 + rel_end + 1;
                        continue;
                    }
                }
            }
        }
        // Avanzar un char completo.
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Convierte un fragmento o página HTML en texto plano legible (con saltos de línea
/// en párrafos, ítems y `<br>`).
pub fn html_to_text(html: &str) -> String {
    // Comentarios HTML fuera.
    let mut cleaned = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(start) = rest.find("<!--") {
        cleaned.push_str(&rest[..start]);
        match rest[start + 4..].find("-->") {
            Some(end) => rest = &rest[start + 4 + end + 3..],
            None => {
                rest = "";
                break;
            }
        }
    }
    cleaned.push_str(rest);

    let chars: Vec<char> = cleaned.chars().collect();
    let mut out = String::with_capacity(cleaned.len());
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        if c == '<' {
            let mut j = i + 1;
            while j < chars.len() && chars[j] != '>' {
                j += 1;
            }
            let tag: String = chars[i + 1..j.min(chars.len())].iter().collect();
            i = (j + 1).min(chars.len());
            let t = tag.trim();
            let closing = t.starts_with('/');
            let name: String = t
                .trim_start_matches('/')
                .chars()
                .take_while(|ch| ch.is_ascii_alphanumeric())
                .collect::<String>()
                .to_ascii_lowercase();
            let self_closing = t.ends_with('/');
            if !closing && !self_closing && (name == "script" || name == "style" || name == "noscript") {
                // Saltar hasta el cierre.
                let close_pat = format!("</{name}");
                let rest_str: String = chars[i..].iter().collect::<String>().to_ascii_lowercase();
                if let Some(pos) = rest_str.find(&close_pat) {
                    let adv = rest_str[..pos].chars().count();
                    i += adv;
                    while i < chars.len() && chars[i] != '>' {
                        i += 1;
                    }
                    i = (i + 1).min(chars.len());
                } else {
                    break;
                }
                continue;
            }
            match name.as_str() {
                "br" => out.push('\n'),
                "li" => {
                    if closing {
                        out.push('\n');
                    } else {
                        ensure_newline(&mut out);
                        out.push_str("- ");
                    }
                }
                "p" | "div" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "tr" | "ul" | "ol"
                | "table" | "section" | "article" | "blockquote" | "hr" => {
                    if closing {
                        out.push('\n');
                    } else {
                        ensure_newline(&mut out);
                    }
                }
                "td" | "th" => {
                    if closing {
                        out.push(' ');
                    }
                }
                _ => {}
            }
            continue;
        }
        let start = i;
        while i < chars.len() && chars[i] != '<' {
            i += 1;
        }
        let raw: String = chars[start..i].iter().collect();
        out.push_str(&decode_entities(&raw));
    }

    // Normalizar líneas: espacios colapsados, sin líneas vacías repetidas.
    let mut lines: Vec<String> = Vec::new();
    for line in out.lines() {
        let l = clean_ws(line);
        if l.is_empty() {
            if !lines.is_empty() && lines.last().map(|x| !x.is_empty()).unwrap_or(false) {
                lines.push(String::new());
            }
        } else {
            lines.push(l);
        }
    }
    while lines.last().map(|l| l.is_empty()).unwrap_or(false) {
        lines.pop();
    }
    lines.join("\n").trim().to_string()
}

/// Resuelve una URL relativa contra una base absoluta.
pub fn absolutize(base: &str, href: &str) -> String {
    let h = href.trim();
    if h.starts_with("http://") || h.starts_with("https://") {
        return h.to_string();
    }
    if let Some(stripped) = h.strip_prefix("//") {
        return format!("https://{stripped}");
    }
    let base = base.trim_end_matches('/');
    if h.starts_with('/') {
        // Origen (esquema + host) de la base.
        if let Some(scheme_end) = base.find("://") {
            let after = &base[scheme_end + 3..];
            let host_end = after.find('/').map(|p| scheme_end + 3 + p).unwrap_or(base.len());
            return format!("{}{}", &base[..host_end], h);
        }
        return format!("{base}{h}");
    }
    format!("{base}/{h}")
}

fn month_number(name: &str) -> Option<u32> {
    let n = cl_job_radar_core::normalize::strip_accents_lower(name);
    Some(match n.trim() {
        "enero" => 1,
        "febrero" => 2,
        "marzo" => 3,
        "abril" => 4,
        "mayo" => 5,
        "junio" => 6,
        "julio" => 7,
        "agosto" => 8,
        "septiembre" | "setiembre" => 9,
        "octubre" => 10,
        "noviembre" => 11,
        "diciembre" => 12,
        _ => return None,
    })
}

/// Convierte fechas chilenas habituales a `YYYY-MM-DD`:
/// "17 de Diciembre de 2026", "02-12-2026", "17/12/2026 16:52", "2026-12-17 16:52:00".
pub fn spanish_date_to_iso(raw: &str) -> Option<String> {
    let t = clean_ws(raw);
    if t.is_empty() {
        return None;
    }
    // ISO ya presente: 2026-12-17...
    if t.len() >= 10 && t.as_bytes()[4] == b'-' && t.as_bytes()[7] == b'-' {
        if t[..4].chars().all(|c| c.is_ascii_digit()) {
            return Some(t[..10].to_string());
        }
    }
    let lower = cl_job_radar_core::normalize::strip_accents_lower(&t);
    if lower.contains(" de ") {
        let toks: Vec<&str> = lower.split_whitespace().collect();
        // día de mes de año  (o "d de mes del año")
        let day = toks.first().and_then(|d| d.parse::<u32>().ok());
        let month = toks.iter().find_map(|w| month_number(w));
        let year = toks.iter().rev().find_map(|w| {
            if w.len() == 4 && w.chars().all(|c| c.is_ascii_digit()) {
                w.parse::<u32>().ok()
            } else {
                None
            }
        });
        if let (Some(d), Some(m), Some(y)) = (day, month, year) {
            return Some(format!("{y:04}-{m:02}-{d:02}"));
        }
    }
    // dd-mm-yyyy
    let date_part = t.split_whitespace().next().unwrap_or(&t);
    let seps: [char; 2] = ['-', '/'];
    for sep in seps {
        let parts: Vec<&str> = date_part.split(sep).collect();
        if parts.len() == 3 {
            if parts[0].len() == 4 {
                return Some(format!("{:04}-{:0>2}-{:0>2}", parts[0], parts[1], parts[2]));
            }
            if parts[2].len() == 4 {
                let d: u32 = parts[0].parse().ok()?;
                let m: u32 = parts[1].parse().ok()?;
                let y: u32 = parts[2].parse().ok()?;
                return Some(format!("{y:04}-{m:02}-{d:02}"));
            }
        }
    }
    None
}

/// Términos de búsqueda efectivos: las keywords o una búsqueda vacía si no hay.
pub fn effective_keywords(query: &SearchQuery) -> Vec<String> {
    let mut ks: Vec<String> = query
        .keywords
        .iter()
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty())
        .collect();
    if ks.is_empty() {
        ks.push(String::new());
    }
    ks
}

/// `true` si el texto contiene la keyword (comparación normalizada por tokens).
pub fn text_has_keyword(text: &str, keyword: &str) -> bool {
    let k = keyword.trim();
    if k.is_empty() {
        return true;
    }
    let hay = cl_job_radar_core::normalize::normalize_text(text);
    cl_job_radar_core::normalize::contains_term(&hay, k)
}

/// Deduplica por `external_id` conservando el primero (dentro de un mismo portal).
pub fn dedupe_by_external_id(jobs: Vec<ScrapedJob>) -> Vec<ScrapedJob> {
    let mut out: Vec<ScrapedJob> = Vec::new();
    for job in jobs {
        if job.external_id.is_empty() {
            continue;
        }
        if !out.iter().any(|j| j.external_id == job.external_id) {
            out.push(job);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_a_texto_con_parrafos_y_listas() {
        let html = "<p>Hola <b>mundo</b> &amp; c&iacute;a.</p><ul><li>Uno</li><li>Dos</li></ul>Requisito:<br>Rust &#x1f4aa;";
        let txt = html_to_text(html);
        assert!(txt.contains("Hola mundo & cía."), "{txt}");
        assert!(txt.contains("- Uno\n- Dos"), "{txt}");
        assert!(txt.contains("Requisito:\nRust 💪"), "{txt}");
        assert!(!txt.contains("<"));
    }

    #[test]
    fn html_sin_scripts_ni_styles() {
        let html = "<style>.x{color:red}</style><script>var a = '<p>no</p>';</script><div>Visible</div>";
        let txt = html_to_text(html);
        assert_eq!(txt, "Visible");
    }

    #[test]
    fn entidades_numericas_y_nombradas() {
        assert_eq!(decode_entities("&#34;Hola&#34; &lt;3 &nbsp;ok"), "\"Hola\" <3  ok");
        assert_eq!(decode_entities("Sin entidades & sueltos"), "Sin entidades & sueltos");
    }

    #[test]
    fn fechas_chilenas() {
        assert_eq!(spanish_date_to_iso("17 de  Diciembre de 2026").as_deref(), Some("2026-12-17"));
        assert_eq!(spanish_date_to_iso("1 de enero de 2027").as_deref(), Some("2027-01-01"));
        assert_eq!(spanish_date_to_iso("02-12-2026 13:07:12").as_deref(), Some("2026-12-02"));
        assert_eq!(spanish_date_to_iso("17/12/2026").as_deref(), Some("2026-12-17"));
        assert_eq!(spanish_date_to_iso("2026-12-17 16:52").as_deref(), Some("2026-12-17"));
        assert_eq!(spanish_date_to_iso("Hace 3 horas"), None);
    }

    #[test]
    fn urls_relativas() {
        assert_eq!(absolutize("https://cl.computrabajo.com", "/ofertas/x"), "https://cl.computrabajo.com/ofertas/x");
        assert_eq!(absolutize("https://www.getonbrd.com/empleos-programador", "https://x.com/jobs/a"), "https://x.com/jobs/a");
        assert_eq!(absolutize("https://www.chiletrabajos.cl", "trabajo/x"), "https://www.chiletrabajos.cl/trabajo/x");
    }

    #[test]
    fn keywords_effective() {
        let q = SearchQuery { keywords: vec![], location: None, max_results: 5 };
        assert_eq!(effective_keywords(&q), vec!["".to_string()]);
        let q2 = SearchQuery { keywords: vec![" rust ".into(), "".into()], location: None, max_results: 5 };
        assert_eq!(effective_keywords(&q2), vec!["rust".to_string()]);
    }
}
