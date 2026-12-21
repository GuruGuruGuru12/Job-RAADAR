//! LinkedIn Jobs Chile (Grupo 2): guest API pública.
//! Lista: `GET /jobs-guest/jobs/api/seeMoreJobPostings/search?keywords={q}&location=Chile&start=0`
//! Detalle: `GET /jobs-guest/jobs/api/jobPosting/{id}`.

use crate::error::ScraperError;
use crate::http::Http;
use crate::util::*;
use crate::JobScraper;
use cl_job_radar_core::{ScrapedJob, SearchQuery};
use scraper::{ElementRef, Html, Selector};

const BASE: &str = "https://www.linkedin.com";

pub struct LinkedIn {
    http: Http,
}

impl LinkedIn {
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

fn strip_query(url: &str) -> String {
    url.split(['?', '#']).next().unwrap_or(url).to_string()
}

fn id_from_card(card: ElementRef<'_>, url: &str) -> Option<String> {
    if let Some(urn) = card.value().attr("data-entity-urn") {
        if let Some(id) = urn.rsplit(':').next() {
            if !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()) {
                return Some(id.to_string());
            }
        }
    }
    let digits: String = strip_query(url)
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

pub fn parse_search_html(html: &str) -> Vec<ScrapedJob> {
    let doc = Html::parse_document(html);
    let card_sel = sel("div.base-card");
    let link_sel = sel("a.base-card__full-link");
    let title_sel = sel(".base-search-card__title");
    let company_sel = sel(".base-search-card__subtitle");
    let location_sel = sel(".job-search-card__location");
    let time_sel = sel("time");

    let mut jobs: Vec<ScrapedJob> = Vec::new();
    for card in doc.select(&card_sel) {
        let href = card
            .select(&link_sel)
            .next()
            .and_then(|a| a.value().attr("href"))
            .unwrap_or("")
            .trim();
        if href.is_empty() {
            continue;
        }
        let url = strip_query(&absolutize(BASE, href));
        let Some(external_id) = id_from_card(card, &url) else {
            continue;
        };
        let title = card
            .select(&title_sel)
            .next()
            .map(text_of)
            .filter(|t| !t.is_empty())
            .or_else(|| card.select(&link_sel).next().map(text_of))
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let company = card.select(&company_sel).next().map(text_of).unwrap_or_default();
        let location = card.select(&location_sel).next().map(text_of).unwrap_or_default();
        let published_at = card
            .select(&time_sel)
            .next()
            .and_then(|t| t.value().attr("datetime").map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
            .and_then(|s| spanish_date_to_iso(&s));
        jobs.push(ScrapedJob {
            source: "linkedin".into(),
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

/// Extrae la descripción del detalle (HTML del guest API).
pub fn parse_detail_html(html: &str) -> Option<String> {
    let doc = Html::parse_document(html);
    let desc_sel = sel("div.description__text");
    let markup = sel(".show-more-less-html__markup");
    let node = doc.select(&desc_sel).next().or_else(|| doc.select(&markup).next())?;
    let text = html_to_text(&node.html());
    if text.trim().is_empty() {
        None
    } else {
        Some(text)
    }
}

fn search_url(keyword: &str, start: usize) -> String {
    format!(
        "{BASE}/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords={}&location=Chile&start={start}",
        urlencoding::encode(keyword)
    )
}

impl JobScraper for LinkedIn {
    fn id(&self) -> &'static str {
        "linkedin"
    }

    fn display_name(&self) -> &'static str {
        "LinkedIn Jobs Chile"
    }

    fn group(&self) -> u8 {
        2
    }

    fn search(&self, query: &SearchQuery) -> Result<Vec<ScrapedJob>, ScraperError> {
        let max = query.max_results.max(1);
        let mut all: Vec<ScrapedJob> = Vec::new();
        for keyword in effective_keywords(query) {
            let mut page_jobs: Vec<ScrapedJob> = Vec::new();
            let mut start = 0usize;
            let mut first = true;
            while page_jobs.len() < max && start <= 50 {
                let url = search_url(&keyword, start);
                let html = match self.http.get_text(&url, Some(&format!("{BASE}/jobs/search"))) {
                    Ok(h) => h,
                    Err(e) if first => return Err(e),
                    Err(_) => break,
                };
                first = false;
                let batch = parse_search_html(&html);
                if batch.is_empty() {
                    break;
                }
                let before = page_jobs.len();
                for job in batch {
                    if !page_jobs.iter().any(|j| j.external_id == job.external_id) {
                        page_jobs.push(job);
                    }
                }
                if page_jobs.len() == before {
                    break;
                }
                start += 25;
            }
            page_jobs.truncate(max);
            for job in &mut page_jobs {
                let detail_url = format!("{BASE}/jobs-guest/jobs/api/jobPosting/{}", job.external_id);
                if let Ok(detail_html) = self.http.get_text(&detail_url, Some(&search_url(&keyword, 0))) {
                    if let Some(desc) = parse_detail_html(&detail_html) {
                        job.description = desc;
                    }
                }
            }
            all.extend(page_jobs);
        }
        Ok(dedupe_by_external_id(all))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SEARCH: &str = include_str!("../../../../research/html/linkedin_api.html");
    const DETAIL: &str = include_str!("../../../../research/html/linkedin_detail.html");

    #[test]
    fn parsea_busqueda_real() {
        let jobs = parse_search_html(SEARCH);
        assert!(jobs.len() >= 5, "n={}", jobs.len());
        let j = &jobs[0];
        assert_eq!(j.source, "linkedin");
        assert_eq!(j.external_id, "4491710452");
        assert_eq!(j.title, "Desarrollador Django Senior - Trabajo Remoto | REF#296994");
        assert_eq!(j.company, "BairesDev");
        assert!(j.location.contains("Chile"), "{}", j.location);
        assert_eq!(j.published_at.as_deref(), Some("2026-12-09"));
        assert!(j.url.starts_with("https://cl.linkedin.com/jobs/view/"), "{}", j.url);
        assert!(!j.url.contains('?'), "{}", j.url);
    }

    #[test]
    fn parsea_detalle_real() {
        let desc = parse_detail_html(DETAIL).expect("detalle");
        assert!(desc.contains("BairesDev"));
        assert!(desc.contains("Django"));
        assert!(desc.len() > 1000, "len={}", desc.len());
        assert!(!desc.contains("<strong"), "quedaron etiquetas HTML");
    }
}
