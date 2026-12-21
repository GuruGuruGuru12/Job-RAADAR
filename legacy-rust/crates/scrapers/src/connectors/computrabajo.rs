//! Computrabajo Chile (Grupo 1): HTML server-side.
//! Búsqueda: `https://cl.computrabajo.com/trabajo-de-{query}` (tarjetas `article.box_offer`).
//! Detalle: `/ofertas-de-trabajo/...` (`div[div-link="oferta"]`).

use crate::error::ScraperError;
use crate::http::Http;
use crate::util::*;
use crate::JobScraper;
use cl_job_radar_core::normalize::{classify_portal_modality, slugify, PortalModality};
use cl_job_radar_core::{ScrapedJob, SearchQuery};
use scraper::{ElementRef, Html, Selector};

pub struct Computrabajo {
    http: Http,
}

impl Computrabajo {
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

fn strip_fragment(url: &str) -> String {
    match url.find('#') {
        Some(i) => url[..i].to_string(),
        None => url.to_string(),
    }
}

fn has_descendant(el: ElementRef<'_>, selector: &Selector) -> bool {
    el.select(selector).next().is_some()
}

pub fn parse_search(html: &str, base_url: &str) -> Vec<ScrapedJob> {
    let doc = Html::parse_document(html);
    let card_sel = sel("article.box_offer");
    let h2_link_sel = sel("h2 a");
    let company_sel = sel("a[offer-grid-article-company-url]");
    let p_fs16_sel = sel("p.fs16");
    let a_sel = sel("a");
    let chips_sel = sel("div.fs13 span.dIB");
    let salary_icon_sel = sel("span.i_salary");
    let home_icon_sel = sel("span.i_home_office");
    let date_sel = sel("p.fs13.fc_aux");

    let mut jobs = Vec::new();
    for card in doc.select(&card_sel) {
        let Some(link) = card.select(&h2_link_sel).next() else {
            continue;
        };
        let href = link.value().attr("href").unwrap_or("").trim();
        if href.is_empty() {
            continue;
        }
        let url = strip_fragment(&absolutize(base_url, href));
        let title = text_of(link);
        if title.is_empty() {
            continue;
        }
        let external_id = card
            .value()
            .attr("data-id")
            .map(|s| s.to_string())
            .or_else(|| card.value().attr("id").map(|s| s.to_string()))
            .unwrap_or_else(|| {
                url.rsplit('/').next().unwrap_or(&url).rsplit('-').next().unwrap_or("job").to_string()
            });

        let company = card
            .select(&company_sel)
            .next()
            .map(text_of)
            .unwrap_or_default();

        // Ubicación: primer `p.fs16` sin enlaces (la fila de empresa tiene <a>).
        let mut location = String::new();
        for p in card.select(&p_fs16_sel) {
            if p.select(&a_sel).next().is_none() {
                let t = text_of(p);
                if !t.is_empty() {
                    location = t;
                    break;
                }
            }
        }

        let mut salary_raw: Option<String> = None;
        let mut portal_modality: Option<String> = None;
        for chip in card.select(&chips_sel) {
            let t = text_of(chip);
            if t.is_empty() {
                continue;
            }
            if has_descendant(chip, &salary_icon_sel) || t.contains('$') {
                salary_raw = Some(t);
            } else if has_descendant(chip, &home_icon_sel)
                || classify_portal_modality(Some(&t)) != PortalModality::Unknown
            {
                portal_modality = Some(t);
            }
        }

        let published_at = card
            .select(&date_sel)
            .next()
            .map(text_of)
            .filter(|s| !s.is_empty());

        jobs.push(ScrapedJob {
            source: "computrabajo".into(),
            external_id,
            url,
            title,
            company,
            location,
            portal_modality,
            salary_raw,
            description: String::new(),
            published_at,
        });
    }
    jobs
}

/// Completa descripción, modalidad y sueldo desde la página de detalle.
pub fn fill_detail(http: &Http, job: &mut ScrapedJob) {
    let Ok(html) = http.get_text(&job.url, Some("https://cl.computrabajo.com/")) else {
        return;
    };
    let doc = Html::parse_document(&html);
    let container_sel = sel("div[div-link='oferta']");
    let Some(container) = doc.select(&container_sel).next() else {
        return;
    };

    let mut parts: Vec<String> = Vec::new();
    let p_sel = sel("p.mbB");
    if let Some(p) = container.select(&p_sel).next() {
        let block = normalize_block(&p.text().collect::<Vec<_>>().join(""));
        if !block.is_empty() {
            parts.push(block);
        }
    }
    let req_head_sel = sel("p.fwB");
    let li_sel = sel("ul.disc li");
    let mut req_items: Vec<String> = container.select(&li_sel).map(text_of).filter(|t| !t.is_empty()).collect();
    if req_items.is_empty() {
        // Algunos avisos listan requerimientos en <p> después del título "Requerimientos".
        if container.select(&req_head_sel).any(|p| text_of(p).to_ascii_lowercase().contains("requerimiento")) {
            let all_p_sel = sel("p");
            let mut after_req = false;
            for p in container.select(&all_p_sel) {
                let t = text_of(p);
                if t.to_ascii_lowercase().contains("requerimiento") {
                    after_req = true;
                    continue;
                }
                if after_req && !t.is_empty() {
                    req_items.push(t);
                }
            }
        }
    }
    if !req_items.is_empty() {
        parts.push(format!("Requerimientos:\n{}", req_items.iter().map(|r| format!("- {r}")).collect::<Vec<_>>().join("\n")));
    }
    let aux_sel = sel("p.fc_aux");
    for p in container.select(&aux_sel) {
        let t = text_of(p);
        if !t.is_empty() && !parts.iter().any(|x| x.contains(&t)) {
            parts.push(t);
        }
    }
    let description = parts.join("\n\n");
    if description.len() > job.description.len() {
        job.description = description;
    }

    // Tags del detalle: modalidad y sueldo más completos.
    let tag_sel = sel("div.mbB span.tag");
    for tag in container.select(&tag_sel) {
        let t = text_of(tag);
        if t.is_empty() {
            continue;
        }
        if t.contains('$') && job.salary_raw.is_none() {
            job.salary_raw = Some(t);
        } else if classify_portal_modality(Some(&t)) != PortalModality::Unknown {
            job.portal_modality = Some(t);
        }
    }
}

impl JobScraper for Computrabajo {
    fn id(&self) -> &'static str {
        "computrabajo"
    }

    fn display_name(&self) -> &'static str {
        "Computrabajo Chile"
    }

    fn group(&self) -> u8 {
        1
    }

    fn search(&self, query: &SearchQuery) -> Result<Vec<ScrapedJob>, ScraperError> {
        let max = query.max_results.max(1);
        let mut all: Vec<ScrapedJob> = Vec::new();
        for keyword in effective_keywords(query) {
            let slug = if keyword.is_empty() {
                "programador".to_string()
            } else {
                slugify(&keyword)
            };
            let url = format!("https://cl.computrabajo.com/trabajo-de-{slug}");
            let html = self.http.get_text(&url, Some("https://cl.computrabajo.com/"))?;
            let mut jobs = parse_search(&html, "https://cl.computrabajo.com");
            jobs.truncate(max);
            for job in &mut jobs {
                fill_detail(&self.http, job);
            }
            all.extend(jobs);
        }
        Ok(dedupe_by_external_id(all))
    }
}
