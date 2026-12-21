//! Empleos Públicos (Grupo 2): API JSON + detalle ASP.NET.
//! La API (`/apiConvocatorias.ashx?page=1&pageSize=120`) ignora consultas de varias
//! palabras ("analista programador" devuelve 0), así que se pagina sin filtro y se
//! filtra en cliente por Cargo / Área de Trabajo. El detalle aporta la descripción.

use crate::error::ScraperError;
use crate::http::Http;
use crate::util::*;
use crate::JobScraper;
use cl_job_radar_core::{ScrapedJob, SearchQuery};
use scraper::{Html, Selector};
use serde::Deserialize;

const BASE: &str = "https://www.empleospublicos.cl";

pub struct EmpleosPublicos {
    http: Http,
}

impl EmpleosPublicos {
    pub fn new() -> Result<Self, ScraperError> {
        Ok(Self { http: Http::new()? })
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct EpPage {
    pub total: i64,
    pub data: Vec<EpItem>,
}

#[derive(Debug, Default, Clone, Deserialize)]
#[serde(default)]
pub struct EpItem {
    #[serde(rename = "Cargo")]
    pub cargo: String,
    #[serde(rename = "Institución / Entidad")]
    pub institucion: String,
    #[serde(rename = "Área de Trabajo")]
    pub area: String,
    #[serde(rename = "Región")]
    pub region: String,
    #[serde(rename = "Ciudad")]
    pub ciudad: String,
    #[serde(rename = "Tipo de Vacante")]
    pub tipo_vacante: String,
    #[serde(rename = "Renta Bruta")]
    pub renta_bruta: String,
    #[serde(rename = "Fecha Inicio")]
    pub fecha_inicio: String,
    #[serde(rename = "Fecha Cierre Convocatoria")]
    pub fecha_cierre: String,
    #[serde(rename = "url")]
    pub url: String,
    #[serde(rename = "Ministerio")]
    pub ministerio: String,
}

pub fn parse_page(body: &str) -> Result<EpPage, ScraperError> {
    serde_json::from_str::<EpPage>(body)
        .map_err(|e| ScraperError::Parse("/apiConvocatorias.ashx".into(), format!("JSON inválido: {e}")))
}

fn external_id_from_url(url: &str) -> Option<String> {
    let re = regex::Regex::new(r"[?&]i=(\d+)").ok()?;
    re.captures(url).map(|c| c[1].to_string())
}

/// Formatea la renta bruta chilena ("2037452,00") como "$2.037.452".
pub fn format_renta(raw: &str) -> Option<String> {
    let t = raw.trim();
    if t.is_empty() {
        return None;
    }
    let cleaned = t.replace('.', "").replace(',', ".");
    let value: f64 = cleaned.parse().ok()?;
    if !value.is_finite() || value < 1000.0 {
        return None;
    }
    let n = value.round() as u64;
    let s = n.to_string();
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push('.');
        }
        out.push(ch);
    }
    Some(format!("${out}"))
}

/// Extrae las secciones relevantes del detalle (descripción, perfil, requisitos).
pub fn parse_detail_html(html: &str) -> Option<String> {
    let doc = Html::parse_document(html);
    let sec_sel = Selector::parse("section.detail-template__module").expect("selector");
    let head_sel = Selector::parse(".detail-template__module-head").expect("selector");
    let mut parts: Vec<String> = Vec::new();
    for (idx, module) in doc.select(&sec_sel).enumerate() {
        let head = module.select(&head_sel).next().map(|h| clean_ws(&h.text().collect::<Vec<_>>().join(" "))).unwrap_or_default();
        let head_low = head.to_ascii_lowercase();
        let text = html_to_text(&module.html());
        let low = text.to_ascii_lowercase();
        let wanted = matches!(idx, 0 | 2 | 3 | 4)
            || head_low.contains("descripción del cargo")
            || head_low.contains("perfil de la función")
            || head_low.contains("vacantes")
            || low.starts_with("requisitos generales");
        if wanted && !text.is_empty() {
            parts.push(text);
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n\n"))
    }
}

fn item_to_base_job(item: &EpItem, index: usize) -> Option<ScrapedJob> {
    let url = absolutize(BASE, &item.url);
    if item.url.trim().is_empty() {
        return None;
    }
    let title = clean_ws(&item.cargo);
    if title.is_empty() {
        return None;
    }
    let external_id = external_id_from_url(&url).unwrap_or_else(|| format!("ep-{index}"));
    let location = [item.ciudad.trim(), item.region.trim()]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
    let salary_raw = format_renta(&item.renta_bruta).map(|v| format!("{v} (Renta Bruta)"));
    Some(ScrapedJob {
        source: "empleospublicos".into(),
        external_id,
        url,
        title,
        company: clean_ws(&item.institucion),
        location,
        portal_modality: None,
        salary_raw,
        description: String::new(),
        published_at: spanish_date_to_iso(&item.fecha_inicio),
    })
}

fn add_detail_notes(job: &mut ScrapedJob, item: &EpItem) {
    let mut extras: Vec<String> = Vec::new();
    if !item.tipo_vacante.trim().is_empty() {
        extras.push(format!("Tipo de vacante: {}", clean_ws(&item.tipo_vacante)));
    }
    if !item.fecha_cierre.trim().is_empty() {
        if let Some(iso) = spanish_date_to_iso(&item.fecha_cierre) {
            extras.push(format!("Cierre de convocatoria: {iso}"));
        }
    }
    if !item.area.trim().is_empty() {
        extras.push(format!("Área de trabajo: {}", clean_ws(&item.area)));
    }
    if !extras.is_empty() {
        if !job.description.is_empty() {
            job.description.push_str("\n\n");
        }
        job.description.push_str(&extras.join(" | "));
    }
}

impl JobScraper for EmpleosPublicos {
    fn id(&self) -> &'static str {
        "empleospublicos"
    }

    fn display_name(&self) -> &'static str {
        "Empleos Públicos"
    }

    fn group(&self) -> u8 {
        2
    }

    fn search(&self, query: &SearchQuery) -> Result<Vec<ScrapedJob>, ScraperError> {
        let max = query.max_results.max(1);
        let keywords = effective_keywords(query);
        // Descarga todas las páginas una sola vez (máx. 5 x 120 = 600 avisos).
        let mut items: Vec<EpItem> = Vec::new();
        let mut page = 1i64;
        loop {
            let url = format!("{BASE}/apiConvocatorias.ashx?page={page}&pageSize=120");
            let first = page == 1;
            let parsed: EpPage = match self.http.get_json(&url, Some(BASE)) {
                Ok(p) => p,
                Err(e) if first => return Err(e),
                Err(_) => break,
            };
            let n = parsed.data.len();
            items.extend(parsed.data);
            if n == 0 || (items.len() as i64) >= parsed.total || page >= 5 {
                break;
            }
            page += 1;
        }

        let mut out: Vec<ScrapedJob> = Vec::new();
        for keyword in &keywords {
            let mut collected = 0usize;
            for (idx, item) in items.iter().enumerate() {
                if collected >= max {
                    break;
                }
                let hay = format!("{} {}", item.cargo, item.area);
                if !text_has_keyword(&hay, keyword) {
                    continue;
                }
                let Some(mut job) = item_to_base_job(item, idx) else {
                    continue;
                };
                if let Ok(detail_html) = self.http.get_text(&job.url, Some(BASE)) {
                    if let Some(desc) = parse_detail_html(&detail_html) {
                        job.description = desc;
                    }
                }
                add_detail_notes(&mut job, item);
                if out.iter().any(|j| j.external_id == job.external_id) {
                    continue;
                }
                out.push(job);
                collected += 1;
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = include_str!("../../../../research/html/ep_api2.json");
    const DETAIL: &str = include_str!("../../../../research/html/ep_detail.html");
    const FILTERS: &str = include_str!("../../../../research/html/ep_filters.json");

    #[test]
    fn parsea_pagina_real() {
        let page = parse_page(PAGE).unwrap();
        assert_eq!(page.total, 264);
        assert_eq!(page.data.len(), 3);
        let it = &page.data[0];
        assert_eq!(it.cargo, "CARGO ANALISTA DEPARTAMENTO PLANES Y PROGRAMAS CONTRATA PROFESIONAL GRADO 12 EUR SEREMI MINVU VALPARAÍSO");
        assert_eq!(it.ciudad, "Valparaíso");
        assert_eq!(it.region, "Región de Valparaíso");
        let job = item_to_base_job(it, 0).unwrap();
        assert_eq!(job.source, "empleospublicos");
        assert_eq!(job.external_id, "145602");
        assert_eq!(job.salary_raw.as_deref(), Some("$2.037.452 (Renta Bruta)"));
        assert_eq!(job.published_at.as_deref(), Some("2026-12-14"));
        assert_eq!(job.location, "Valparaíso, Región de Valparaíso");
        assert_eq!(job.url, it.url);
        // Filtro por keyword de una sola palabra (lo que sí funciona en el portal).
        assert!(text_has_keyword(&it.cargo, "analista"));
        assert!(!text_has_keyword(&it.cargo, "programador"));
        let mut j2 = job.clone();
        add_detail_notes(&mut j2, it);
        assert!(j2.description.contains("Tipo de vacante: Contrata"));
    }

    #[test]
    fn renta_y_detalle() {
        assert_eq!(format_renta("2037452,00").as_deref(), Some("$2.037.452"));
        assert_eq!(format_renta("1,00"), None);
        assert_eq!(format_renta(""), None);
        let desc = parse_detail_html(DETAIL).expect("detalle");
        assert!(desc.contains("Descripción del Cargo"), "{}", &desc[..120.min(desc.len())]);
        assert!(desc.contains("Funciones del Cargo"));
        assert!(desc.contains("Perfil de la Función"));
        assert!(desc.contains("Requisitos Generales"));
        // No debe incluir la calendarización ni el pie del sitio.
        assert!(!desc.contains("Preguntas Postulante"));
        assert!(desc.len() > 1500);
    }

    #[test]
    fn fixtures_de_filtros_son_json_valido() {
        let v: serde_json::Value = serde_json::from_str(FILTERS).unwrap();
        assert!(v.get("regions").is_some());
    }
}
