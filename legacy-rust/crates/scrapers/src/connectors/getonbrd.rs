//! Get on Board (Grupo 2): HTML server-side.
//! Búsqueda: `https://www.getonbrd.com/empleos-{query}` (`a.results-item`).
//! Detalle: `#job-body` + tooltip de modalidad.

use crate::error::ScraperError;
use crate::http::Http;
use crate::util::*;
use crate::JobScraper;
use cl_job_radar_core::normalize::slugify;
use cl_job_radar_core::{ScrapedJob, SearchQuery};
use scraper::{ElementRef, Html, Selector};

const BASE: &str = "https://www.getonbrd.com";

pub struct GetOnBoard {
    http: Http,
}

impl GetOnBoard {
    pub fn new() -> Result<Self, ScraperError> {
        Ok(Self { http: Http::new()? })
    }
}

fn sel(s: &str) -> Selector {
    Selector::parse(s).expect("selector CSS inválido")
}

fn text_of(el: ElementRef<'_>) -> String {
    clean_ws(&el.text().collect::<Vec<_>>().join(" "))
}

fn english_month(name: &str) -> Option<u32> {
    Some(match name.trim().to_ascii_lowercase().as_str() {
        "jan" | "january" => 1,
        "feb" | "february" => 2,
        "mar" | "march" => 3,
        "apr" | "april" => 4,
        "may" => 5,
        "jun" | "june" => 6,
        "jul" | "july" => 7,
        "aug" | "august" => 8,
        "sep" | "sept" | "september" => 9,
        "oct" | "october" => 10,
        "nov" | "november" => 11,
        "dec" | "december" => 12,
        _ => return None,
    })
}

/// Fecha de tarjeta GOB: "Apr 08" (sin año) → `YYYY-MM-DD` usando el año actual
/// (si la fecha queda en el futuro, se asume el año anterior).
pub fn parse_card_date(raw: &str) -> Option<String> {
    let t = clean_ws(raw);
    if t.is_empty() {
        return None;
    }
    if let Some(iso) = spanish_date_to_iso(&t) {
        return Some(iso);
    }
    let toks: Vec<&str> = t.split_whitespace().collect();
    if toks.len() == 2 {
        let month = english_month(toks[0])?;
        let day: u32 = toks[1].trim_end_matches(',').parse().ok()?;
        let now = chrono::Local::now();
        let mut year = chrono::Datelike::year(&now);
        let today_month = chrono::Datelike::month(&now);
        let today_day = chrono::Datelike::day(&now);
        if month > today_month || (month == today_month && day > today_day) {
            year -= 1;
        }
        return Some(format!("{year:04}-{month:02}-{day:02}"));
    }
    None
}

pub fn parse_search_html(html: &str) -> Vec<ScrapedJob> {
    let doc = Html::parse_document(html);
    let card_sel = sel("ul.gb-results-list > a.results-item");
    let title_sel = sel("h4.results-list-title strong");
    let company_sel = sel(".size0 strong");
    let location_sel = sel("span.location");
    let tooltip_sel = sel("span.tooltipster");
    let date_sel = sel(".results-secondary .opacity-half.size0");

    let mut jobs = Vec::new();
    for card in doc.select(&card_sel) {
        let href = card.value().attr("href").unwrap_or("").trim();
        if href.is_empty() {
            continue;
        }
        let url = absolutize(BASE, href);
        let Some(title) = card.select(&title_sel).next().map(text_of).filter(|t| !t.is_empty()) else {
            continue;
        };
        let external_id = url
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .unwrap_or("")
            .to_string();
        if external_id.is_empty() {
            continue;
        }
        let company = card.select(&company_sel).next().map(text_of).unwrap_or_default();
        let location = card.select(&location_sel).next().map(text_of).unwrap_or_default();
        let tooltip = card
            .select(&tooltip_sel)
            .next()
            .and_then(|t| t.value().attr("title"))
            .map(clean_ws)
            .filter(|s| !s.is_empty());
        let portal_modality = if location.is_empty() {
            tooltip.clone()
        } else {
            Some(location.clone())
        };
        let published_at = card.select(&date_sel).next().and_then(|d| parse_card_date(&text_of(d)));
        jobs.push(ScrapedJob {
            source: "getonbrd".into(),
            external_id,
            url,
            title,
            company,
            location: String::new(), // GOB no da ciudad: la ubicación es la modalidad
            portal_modality,
            salary_raw: None,
            description: tooltip.map(|t| format!("Modalidad declarada por el portal: {t}")).unwrap_or_default(),
            published_at,
        });
    }
    jobs
}

/// Extrae descripción y metadatos del detalle.
pub fn parse_detail_html(html: &str) -> Option<DetailParts> {
    let doc = Html::parse_document(html);
    let body_sel = sel("#job-body");
    let body = doc.select(&body_sel).next()?;
    let body_text = html_to_text(&body.html());
    if body_text.trim().is_empty() {
        return None;
    }
    let mut parts = vec![body_text];

    let text_sel = sel(".size0");
    let tooltip_text = doc
        .select(&text_sel)
        .map(text_of)
        .find(|t| t.to_ascii_lowercase().contains("remoto") || t.to_ascii_lowercase().contains("híbrido") || t.to_ascii_lowercase().contains("hibrido") || t.to_ascii_lowercase().contains("presencial"));
    if let Some(tt) = &tooltip_text {
        parts.push(format!("Modalidad declarada por el portal: {tt}"));
    }
    let remote_label = doc
        .select(&sel("strong.size1"))
        .next()
        .map(text_of)
        .filter(|s| !s.is_empty());

    let time_sel = sel("time");
    let published_at = doc
        .select(&time_sel)
        .filter_map(|t| spanish_date_to_iso(&text_of(t)))
        .next();

    let title = doc.select(&sel("h1")).next().map(text_of).filter(|t| !t.is_empty());

    Some(DetailParts {
        description: parts.join("\n\n"),
        remote_label,
        published_at,
        title,
    })
}

#[derive(Debug, Clone)]
pub struct DetailParts {
    pub description: String,
    pub remote_label: Option<String>,
    pub published_at: Option<String>,
    pub title: Option<String>,
}

impl JobScraper for GetOnBoard {
    fn id(&self) -> &'static str {
        "getonbrd"
    }

    fn display_name(&self) -> &'static str {
        "Get on Board"
    }

    fn group(&self) -> u8 {
        2
    }

    fn search(&self, query: &SearchQuery) -> Result<Vec<ScrapedJob>, ScraperError> {
        let max = query.max_results.max(1);
        let mut all: Vec<ScrapedJob> = Vec::new();
        for keyword in effective_keywords(query) {
            let slug = if keyword.is_empty() { "programador".to_string() } else { slugify(&keyword) };
            let url = format!("{BASE}/empleos-{slug}");
            let html = self.http.get_text(&url, Some(BASE))?;
            let mut jobs = parse_search_html(&html);
            jobs.truncate(max);
            for job in &mut jobs {
                let full_url = format!("{BASE}/jobs/{}", job.url.trim_end_matches('/').rsplit('/').next().unwrap_or(""));
                // La URL de la tarjeta suele incluir el slug (empleo-remoto, etc.).
                let target = if job.url.starts_with("https://www.getonbrd.com/jobs/") { job.url.clone() } else { full_url };
                if let Ok(detail_html) = self.http.get_text(&target, Some(&url)) {
                    if let Some(parts) = parse_detail_html(&detail_html) {
                        if parts.description.len() > job.description.len() {
                            job.description = parts.description;
                        }
                        if job.portal_modality.as_deref().map(|s| s.is_empty()).unwrap_or(true) {
                            job.portal_modality = parts.remote_label;
                        }
                        if job.published_at.is_none() {
                            job.published_at = parts.published_at;
                        }
                    }
                }
            }
            all.extend(jobs);
        }
        Ok(dedupe_by_external_id(all))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SEARCH: &str = include_str!("../../../../research/html/getonbrd_search.html");
    const DETAIL: &str = include_str!("../../../../research/html/getonbrd_detail.html");

    #[test]
    fn parsea_busqueda_real() {
        let jobs = parse_search_html(SEARCH);
        assert!(jobs.len() >= 20, "n={}", jobs.len());
        let j = jobs.iter().find(|j| j.url.contains("desarrollador-a-de-software-bc-tecnologia-remote")).expect("BC Tecnología");
        assert_eq!(j.source, "getonbrd");
        assert_eq!(j.title, "Desarrollador/a de Software");
        assert_eq!(j.company, "BC Tecnología");
        // GOB no publica ciudad en la tarjeta: la ubicación es la modalidad ("Remoto (Chile)").
        assert!(j.location.is_empty());
        assert!(j.portal_modality.as_deref().unwrap_or("").to_lowercase().starts_with("remoto"), "{:?}", j.portal_modality);
        assert!(j.description.to_lowercase().contains("100% remoto"), "{}", j.description);
        assert_eq!(j.external_id, "desarrollador-a-de-software-bc-tecnologia-remote");
        assert!(j.published_at.is_some());
    }

    #[test]
    fn parsea_detalle_real() {
        let d = parse_detail_html(DETAIL).expect("detalle");
        assert!(d.description.contains("Objetivo del Cargo"), "{}", &d.description[..200.min(d.description.len())]);
        assert!(d.description.len() > 1000);
        assert!(d.description.to_lowercase().contains("100% remoto"), "{}", d.description);
        assert_eq!(d.published_at.as_deref(), Some("2026-06-24"));
    }

    #[test]
    fn fechas_de_tarjeta() {
        assert_eq!(parse_card_date("Apr 08"), Some(format!("{}", {
            let now = chrono::Local::now();
            let y = chrono::Datelike::year(&now);
            let m = chrono::Datelike::month(&now);
            let d = chrono::Datelike::day(&now);
            let year = if 4 > m || (4 == m && 8 > d) { y - 1 } else { y };
            format!("{year:04}-04-08")
        })));
        assert_eq!(parse_card_date("24 de junio de 2026").as_deref(), Some("2026-06-24"));
        assert_eq!(parse_card_date("basura"), None);
    }
}
