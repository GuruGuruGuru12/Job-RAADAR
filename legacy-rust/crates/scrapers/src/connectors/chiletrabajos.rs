//! Chiletrabajos (Grupo 1): HTML server-side.
//! Búsqueda: `https://www.chiletrabajos.cl/encuentra-un-empleo?2={query}` (tarjetas
//! `div.col-sm-12.px-0[onclick]`). Detalle: `#detalle-oferta .job-item.detalle`.

use crate::error::ScraperError;
use crate::http::Http;
use crate::util::*;
use crate::JobScraper;
use cl_job_radar_core::normalize::slugify;
use cl_job_radar_core::{ScrapedJob, SearchQuery};
use scraper::{ElementRef, Html, Selector};

const BASE: &str = "https://www.chiletrabajos.cl";

pub struct Chiletrabajos {
    http: Http,
}

impl Chiletrabajos {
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

fn trailing_digits(s: &str) -> Option<String> {
    let digits: String = s
        .trim_end_matches('/')
        .chars()
        .rev()
        .take_while(|c| c.is_ascii_digit())
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    if digits.is_empty() {
        None
    } else {
        Some(digits)
    }
}

/// Texto propio de un elemento excluyendo el de sus enlaces.
fn own_text(el: ElementRef<'_>) -> String {
    let mut out = String::new();
    for node in el.children() {
        if let Some(t) = node.value().as_text() {
            out.push_str(t.text.as_ref());
        }
    }
    clean_ws(&out)
}

pub fn parse_search_html(html: &str) -> Vec<ScrapedJob> {
    let doc = Html::parse_document(html);
    let card_sel = sel("div.col-sm-12.px-0[onclick]");
    let title_sel = sel("h2.title a");
    let meta_sel = sel("h3.meta");
    let a_sel = sel("a");

    let mut jobs = Vec::new();
    for card in doc.select(&card_sel) {
        let Some(link) = card.select(&title_sel).next() else {
            continue; // tarjetas vacías / publicidad
        };
        let href = link.value().attr("href").unwrap_or("").trim().to_string();
        let title = text_of(link);
        if href.is_empty() || title.is_empty() {
            continue;
        }
        let url = absolutize(BASE, &href);
        let Some(external_id) = trailing_digits(&url) else {
            continue;
        };

        let mut company = String::new();
        let mut location = String::new();
        let mut published_at: Option<String> = None;
        for (i, meta) in card.select(&meta_sel).enumerate() {
            if i == 0 {
                let anchors: Vec<ElementRef<'_>> = meta.select(&a_sel).collect();
                company = own_text(meta).trim_end_matches(',').trim().to_string();
                if let Some(last) = anchors.last() {
                    location = text_of(*last);
                }
            } else {
                let raw = text_of(meta);
                // Quita prefijos relativos tipo "hace 9 dias" si los hay.
                if let Some(iso) = spanish_date_to_iso(&raw) {
                    published_at = Some(iso);
                }
            }
        }

        jobs.push(ScrapedJob {
            source: "chiletrabajos".into(),
            external_id,
            url,
            title,
            company,
            location,
            portal_modality: None,
            salary_raw: None,
            description: String::new(),
            published_at,
        });
    }
    jobs
}

/// Extrae la descripción desde la página de detalle.
pub fn parse_detail_html(html: &str) -> Option<String> {
    let doc = Html::parse_document(html);
    let det_sel = sel("#detalle-oferta .job-item.detalle");
    let det = doc.select(&det_sel).next()?;
    let px_sel = sel("div.p-x-3");
    let px = det.select(&px_sel).next()?;
    // El cuerpo es el hijo directo con más texto sin clase (los demás son botones/encabezados).
    let div_sel = sel("div");
    let mut best = String::new();
    for child in px.select(&div_sel) {
        if child.parent().map(|p| p.id()) != Some(px.id()) {
            continue;
        }
        let class = child.value().attr("class").unwrap_or("");
        if class.contains("botones-desc") || class.contains("social-share") || class.contains("form-group") {
            continue;
        }
        let text = html_to_text(&child.html());
        if text.len() > best.len() {
            best = text;
        }
    }
    if best.trim().is_empty() {
        None
    } else {
        Some(best)
    }
}

impl JobScraper for Chiletrabajos {
    fn id(&self) -> &'static str {
        "chiletrabajos"
    }

    fn display_name(&self) -> &'static str {
        "Chiletrabajos"
    }

    fn group(&self) -> u8 {
        1
    }

    fn search(&self, query: &SearchQuery) -> Result<Vec<ScrapedJob>, ScraperError> {
        let max = query.max_results.max(1);
        let mut all: Vec<ScrapedJob> = Vec::new();
        for keyword in effective_keywords(query) {
            let q = if keyword.is_empty() { "programador" } else { keyword.as_str() };
            let url = format!("{BASE}/encuentra-un-empleo?2={}", urlencoding::encode(q));
            let html = self.http.get_text(&url, Some(BASE))?;
            let mut jobs = parse_search_html(&html);
            jobs.truncate(max);
            for job in &mut jobs {
                if let Ok(detail_html) = self.http.get_text(&job.url, Some(&url)) {
                    if let Some(desc) = parse_detail_html(&detail_html) {
                        job.description = desc;
                    }
                }
            }
            all.extend(jobs);
        }
        Ok(dedupe_by_external_id(all))
    }
}

/// Slug de URL para un aviso (no usado en consultas, expuesto para el worker/registro).
pub fn search_url(keyword: &str) -> String {
    format!("{BASE}/encuentra-un-empleo?2={}", slugify(keyword))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SEARCH: &str = include_str!("../../../../research/html/chiletrabajos_search.html");
    const DETAIL: &str = include_str!("../../../../research/html/chiletrabajos_detail.html");

    #[test]
    fn parsea_busqueda_real() {
        let jobs = parse_search_html(SEARCH);
        assert!(jobs.len() >= 20, "pocas tarjetas: {}", jobs.len());
        let j = &jobs[0];
        assert_eq!(j.source, "chiletrabajos");
        assert_eq!(j.external_id, "3908256");
        assert_eq!(j.title, "Analista Programador");
        assert_eq!(j.company, "Coldwell banker chile");
        assert_eq!(j.location, "Santiago");
        assert_eq!(j.published_at.as_deref(), Some("2026-12-17"));
        assert_eq!(j.url, "https://www.chiletrabajos.cl/trabajo/analista-programador-3908256");
        assert!(jobs.iter().all(|j| !j.title.is_empty() && !j.external_id.is_empty()));
    }

    #[test]
    fn parsea_detalle_real() {
        let desc = parse_detail_html(DETAIL).expect("detalle");
        assert!(desc.contains("Analistas Programadores"));
        assert!(desc.contains("Node.js"));
        assert!(desc.len() > 800, "len={}", desc.len());
    }
}
