//! Trabajando.cl (Grupo 1): API JSON pública.
//! Lista: `GET /api/searchjob?palabraClave={q}&pagina=1&orden=RANKING&tipoOrden=DESC`.
//! Detalle: `GET /api/ofertas/{idOferta}`.

use crate::error::ScraperError;
use crate::http::Http;
use crate::util::*;
use crate::JobScraper;
use cl_job_radar_core::normalize::slugify;
use cl_job_radar_core::{ScrapedJob, SearchQuery};
use serde::Deserialize;

const BASE: &str = "https://www.trabajando.cl";

pub struct Trabajando {
    http: Http,
}

impl Trabajando {
    pub fn new() -> Result<Self, ScraperError> {
        Ok(Self { http: Http::new()? })
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct SearchResponse {
    ofertas: Vec<ListItem>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct ListItem {
    #[serde(deserialize_with = "cl_job_radar_core::serde_util::de_string")]
    id_oferta: String,
    nombre_cargo: String,
    nombre_empresa: String,
    descripcion_oferta: String,
    ubicacion: String,
    nombre_jornada: String,
    fecha_publicacion: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Detail {
    slug: String,
    nombre_cargo: String,
    descripcion_oferta: String,
    requisitos_minimos: String,
    nombre_empresa_fantasia: String,
    nombre_empresa: String,
    mostrar_sueldo: bool,
    sueldo: Option<f64>,
    nombre_moneda: String,
    nombre_jornada: String,
    fecha_publicacion_formato_ingles: String,
    ubicacion: Option<DetailUbicacion>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct DetailUbicacion {
    nombre_comuna: String,
    nombre_region: String,
}

fn clean_title(s: &str) -> String {
    clean_ws(s)
}

fn parse_list_item(item: &ListItem, keyword_slug: &str) -> Option<ScrapedJob> {
    if item.id_oferta.trim().is_empty() || item.nombre_cargo.trim().is_empty() {
        return None;
    }
    let id = item.id_oferta.trim().to_string();
    let fallback_slug = format!("{id}-{}", slugify(&clean_title(&item.nombre_cargo)));
    let url = format!("{BASE}/trabajo-{keyword_slug}/trabajo/{fallback_slug}");
    let is_confidencial = cl_job_radar_core::normalize::normalize_company(&item.nombre_empresa).is_empty();
    Some(ScrapedJob {
        source: "trabajando".into(),
        external_id: id,
        url,
        title: clean_title(&item.nombre_cargo),
        company: if is_confidencial { String::new() } else { clean_ws(&item.nombre_empresa) },
        location: clean_ws(&item.ubicacion),
        portal_modality: None,
        salary_raw: None,
        description: clean_title(&item.descripcion_oferta),
        published_at: spanish_date_to_iso(&item.fecha_publicacion),
    })
}

/// Parsea la respuesta de `/api/searchjob` y construye los avisos base.
pub fn parse_search_json(body: &str, keyword: &str) -> Result<Vec<ScrapedJob>, ScraperError> {
    let parsed: SearchResponse = serde_json::from_str(body)
        .map_err(|e| ScraperError::Parse("/api/searchjob".into(), format!("JSON inválido: {e}")))?;
    let kslug = if keyword.trim().is_empty() { "programador".to_string() } else { slugify(keyword) };
    Ok(parsed.ofertas.iter().filter_map(|it| parse_list_item(it, &kslug)).collect())
}

/// Aplica el detalle `/api/ofertas/{id}` sobre el aviso base.
pub fn apply_detail(job: &mut ScrapedJob, detail_body: &str) {
    let Ok(d) = serde_json::from_str::<Detail>(detail_body) else {
        return;
    };
    if !d.slug.trim().is_empty() {
        // Conserva el prefijo de búsqueda del portal: /trabajo-{q}/trabajo/{slug}
        let prefix = job
            .url
            .rsplit_once("/trabajo/")
            .map(|(p, _)| format!("{p}/trabajo/"))
            .unwrap_or_else(|| format!("{BASE}/trabajo-programador/trabajo/"));
        job.url = format!("{prefix}{}", d.slug.trim());
    }
    if !d.nombre_cargo.trim().is_empty() {
        job.title = clean_title(&d.nombre_cargo);
    }
    let company = if !d.nombre_empresa_fantasia.trim().is_empty() {
        d.nombre_empresa_fantasia.trim()
    } else {
        d.nombre_empresa.trim()
    };
    if !company.is_empty() && !cl_job_radar_core::normalize::normalize_company(company).is_empty() {
        job.company = clean_ws(company);
    }
    if let Some(u) = &d.ubicacion {
        let loc = [u.nombre_comuna.trim(), u.nombre_region.trim()]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        if !loc.is_empty() {
            job.location = loc;
        }
    }
    let mut parts: Vec<String> = Vec::new();
    let desc = html_to_text(&d.descripcion_oferta);
    if !desc.is_empty() {
        parts.push(desc);
    }
    let req = html_to_text(&d.requisitos_minimos);
    if !req.is_empty() {
        parts.push(req);
    }
    if !d.nombre_jornada.trim().is_empty() {
        parts.push(format!("Jornada: {}", clean_ws(&d.nombre_jornada)));
    }
    let full_desc = parts.join("\n\n");
    if full_desc.len() > job.description.len() {
        job.description = full_desc;
    }
    if d.mostrar_sueldo {
        if let Some(s) = d.sueldo {
            if s > 0.0 {
                let currency = if d.nombre_moneda.trim().is_empty() { "CLP" } else { d.nombre_moneda.trim() };
                job.salary_raw = Some(format!("${} ({currency})", format_thousands(s.round() as u64)));
            }
        }
    }
    if !d.fecha_publicacion_formato_ingles.trim().is_empty() {
        if let Some(iso) = spanish_date_to_iso(&d.fecha_publicacion_formato_ingles.trim()) {
            job.published_at = Some(iso);
        }
    }
}

fn format_thousands(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push('.');
        }
        out.push(ch);
    }
    out
}

impl JobScraper for Trabajando {
    fn id(&self) -> &'static str {
        "trabajando"
    }

    fn display_name(&self) -> &'static str {
        "Trabajando.cl"
    }

    fn group(&self) -> u8 {
        1
    }

    fn search(&self, query: &SearchQuery) -> Result<Vec<ScrapedJob>, ScraperError> {
        let max = query.max_results.max(1);
        let mut all: Vec<ScrapedJob> = Vec::new();
        for keyword in effective_keywords(query) {
            let list_url = format!(
                "{BASE}/api/searchjob?palabraClave={}&pagina=1&orden=RANKING&tipoOrden=DESC",
                urlencoding::encode(&keyword)
            );
            let body = self.http.get_text(&list_url, Some(BASE))?;
            let mut jobs = parse_search_json(&body, &keyword)?;
            jobs.truncate(max);
            for job in &mut jobs {
                let detail_url = format!("{BASE}/api/ofertas/{}", job.external_id);
                if let Ok(detail_body) = self.http.get_text(&detail_url, Some(BASE)) {
                    apply_detail(job, &detail_body);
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

    const LIST: &str = include_str!("../../../../research/html/trabajando_flow_json1.json");
    const DETAIL: &str = include_str!("../../../../research/html/trabajando_flow_json2.json");

    #[test]
    fn parsea_lista_real() {
        let jobs = parse_search_json(LIST, "programador").unwrap();
        assert!(jobs.len() >= 10, "n={}", jobs.len());
        let j = jobs.iter().find(|j| j.external_id == "6162927").expect("id 6162927");
        assert_eq!(j.title, "TENS - ONCOLOGÍA PROGRAMA DE VERANO");
        assert_eq!(j.company, ""); // Empresa Confidencial -> vacío
        assert_eq!(j.location, "Providencia, Metropolitana de Santiago");
        assert_eq!(j.published_at.as_deref(), Some("2026-12-17"));
        assert!(j.url.starts_with("https://www.trabajando.cl/trabajo-programador/trabajo/6162927-"));
        let pya = jobs.iter().find(|j| j.external_id == "6162194").unwrap();
        assert_eq!(pya.company, "PYA");
        assert_eq!(pya.title, "Programador de Obra");
    }

    #[test]
    fn aplica_detalle_real() {
        let mut jobs = parse_search_json(LIST, "programador").unwrap();
        let job = jobs.iter_mut().find(|j| j.external_id == "6162927").unwrap();
        assert!(job.description.len() < 120); // descripción corta de la lista
        apply_detail(job, DETAIL);
        assert_eq!(job.url, "https://www.trabajando.cl/trabajo-programador/trabajo/6162927-tens-oncologia-programa-de-verano");
        assert!(job.description.contains("Técnicos en Enfermería"), "{}", job.description);
        assert!(job.description.contains("Requisitos"), "{}", job.description);
        assert!(job.description.len() > 500);
        assert_eq!(job.published_at.as_deref(), Some("2026-12-17"));
        // mostrarSueldo=false en el fixture → sin sueldo inventado.
        assert!(job.salary_raw.is_none());
    }
}
