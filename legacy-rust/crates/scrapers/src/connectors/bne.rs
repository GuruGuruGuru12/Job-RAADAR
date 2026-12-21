//! Bolsa Nacional de Empleo (Grupo 2): API JSON pública.
//! `POST https://bne.gob.cl/api/ofertas/busqueda?page={page}&size=20` con
//! `{"textoBusqueda": "<keyword>"}`. La respuesta ya incluye la descripción.

use crate::error::ScraperError;
use crate::http::Http;
use crate::util::*;
use crate::JobScraper;
use cl_job_radar_core::{ScrapedJob, SearchQuery};
use serde::Deserialize;

const BASE: &str = "https://bne.gob.cl";

pub struct Bne {
    http: Http,
}

impl Bne {
    pub fn new() -> Result<Self, ScraperError> {
        Ok(Self { http: Http::new()? })
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct BnePage {
    pub content: Vec<BneItem>,
    #[serde(rename = "totalPages")]
    pub total_pages: Option<i64>,
    #[serde(rename = "totalElements")]
    pub total_elements: Option<i64>,
    pub number: Option<i64>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct BneItem {
    pub id: Option<i64>,
    #[serde(rename = "codigoOferta")]
    pub codigo_oferta: String,
    pub empresario: Option<BneEmpresa>,
    #[serde(rename = "nombrePuesto")]
    pub nombre_puesto: String,
    pub region: Option<BneNamed>,
    pub comuna: Option<BneNamed>,
    #[serde(rename = "rangoSalarial")]
    pub rango_salarial: Option<BneNamed>,
    #[serde(rename = "jornadaLaboral")]
    pub jornada_laboral: Option<BneNamed>,
    #[serde(rename = "tipoTrabajo")]
    pub tipo_trabajo: Option<BneNamed>,
    #[serde(rename = "fechaPublicacion")]
    pub fecha_publicacion: Option<String>,
    pub descripcion: Option<String>,
    #[serde(rename = "mostrarSueldo")]
    pub mostrar_sueldo: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct BneEmpresa {
    #[serde(rename = "nombreComercial")]
    pub nombre_comercial: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct BneNamed {
    pub nombre: String,
}

fn joined_nonempty(parts: &[Option<&str>]) -> String {
    parts
        .iter()
        .filter_map(|p| p.map(str::trim))
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(", ")
}

/// Convierte la respuesta JSON de BNE en avisos.
pub fn parse_page(body: &str) -> Result<BnePage, ScraperError> {
    serde_json::from_str::<BnePage>(body)
        .map_err(|e| ScraperError::Parse("/api/ofertas/busqueda".into(), format!("JSON inválido: {e}")))
}

pub fn item_to_job(item: &BneItem) -> Option<ScrapedJob> {
    let id = item.id?;
    let title = clean_ws(&item.nombre_puesto);
    if title.is_empty() {
        return None;
    }
    let company_raw = item
        .empresario
        .as_ref()
        .map(|e| clean_ws(&e.nombre_comercial))
        .unwrap_or_default();
    let company = if cl_job_radar_core::normalize::normalize_company(&company_raw).is_empty() {
        String::new()
    } else {
        company_raw
    };
    let location = joined_nonempty(&[
        item.comuna.as_ref().map(|c| c.nombre.as_str()),
        item.region.as_ref().map(|r| r.nombre.as_str()),
    ]);
    let portal_modality = item
        .tipo_trabajo
        .as_ref()
        .map(|t| clean_ws(&t.nombre))
        .filter(|s| !s.is_empty());
    let salary_raw = if item.mostrar_sueldo.unwrap_or(false) {
        item.rango_salarial
            .as_ref()
            .map(|r| clean_ws(&r.nombre))
            .filter(|s| !s.is_empty())
    } else {
        None
    };

    let mut desc_parts: Vec<String> = Vec::new();
    if let Some(d) = &item.descripcion {
        let t = d.replace("\r\n", "\n").trim().to_string();
        if !t.is_empty() {
            desc_parts.push(t);
        }
    }
    let mut extras: Vec<String> = Vec::new();
    if let Some(j) = &item.jornada_laboral {
        if !j.nombre.trim().is_empty() {
            extras.push(format!("Jornada: {}", clean_ws(&j.nombre)));
        }
    }
    if let Some(t) = &item.tipo_trabajo {
        if !t.nombre.trim().is_empty() {
            extras.push(format!("Modalidad: {}", clean_ws(&t.nombre)));
        }
    }
    if !extras.is_empty() {
        desc_parts.push(extras.join(" | "));
    }

    let external_id = if item.codigo_oferta.trim().is_empty() {
        id.to_string()
    } else {
        format!("{}:{}", id, item.codigo_oferta.trim())
    };

    Some(ScrapedJob {
        source: "bne".into(),
        external_id,
        url: format!("{BASE}/ofertas/{id}"),
        title,
        company,
        location,
        portal_modality,
        salary_raw,
        description: desc_parts.join("\n\n"),
        published_at: item.fecha_publicacion.as_deref().and_then(spanish_date_to_iso),
    })
}

impl JobScraper for Bne {
    fn id(&self) -> &'static str {
        "bne"
    }

    fn display_name(&self) -> &'static str {
        "Bolsa Nacional de Empleo (BNE)"
    }

    fn group(&self) -> u8 {
        2
    }

    fn search(&self, query: &SearchQuery) -> Result<Vec<ScrapedJob>, ScraperError> {
        let max = query.max_results.max(1);
        let mut all: Vec<ScrapedJob> = Vec::new();
        for keyword in effective_keywords(query) {
            let body = serde_json::json!({ "textoBusqueda": keyword });
            let mut page = 0i64;
            let mut collected = 0usize;
            // La primera página propaga el error (portal caído / bloqueado); las
            // siguientes cortan la paginación sin perder lo ya obtenido.
            let mut first = true;
            loop {
                let url = format!("{BASE}/api/ofertas/busqueda?page={page}&size=20");
                let parsed: BnePage = match self.http.post_json(&url, &body, Some(BASE), Some(BASE)) {
                    Ok(v) => v,
                    Err(e) if first => return Err(e),
                    Err(_) => break,
                };
                if parsed.content.is_empty() {
                    break;
                }
                for item in &parsed.content {
                    if collected >= max {
                        break;
                    }
                    if let Some(job) = item_to_job(item) {
                        all.push(job);
                        collected += 1;
                    }
                }
                first = false;
                let total_pages = parsed.total_pages.unwrap_or(1);
                page += 1;
                if collected >= max || page >= total_pages.max(1) || page >= 5 {
                    break;
                }
            }
        }
        Ok(dedupe_by_external_id(all))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = include_str!("../../../../research/html/bne_search_programador.json");

    #[test]
    fn parsea_respuesta_real() {
        let page = parse_page(PAGE).unwrap();
        assert_eq!(page.total_elements, Some(18));
        assert_eq!(page.total_pages, Some(2));
        assert_eq!(page.content.len(), 10);
        let with_salary = page.content.iter().find(|i| i.mostrar_sueldo == Some(true)).unwrap();
        assert_eq!(with_salary.rango_salarial.as_ref().unwrap().nombre, "$2.260.001 o más");
        let job = item_to_job(&page.content[0]).unwrap();
        assert_eq!(job.source, "bne");
        assert_eq!(job.external_id, "1609694:2026-177484");
        assert_eq!(job.url, "https://bne.gob.cl/ofertas/1609694");
        assert_eq!(job.title, "Analista Programador");
        assert_eq!(job.company, "FORUM SERVICIOS FINANCIEROS S.A.");
        assert_eq!(job.location, "Las Condes, Metropolitana");
        assert_eq!(job.portal_modality.as_deref(), Some("Híbrido"));
        assert_eq!(job.published_at.as_deref(), Some("2026-12-17"));
        assert!(job.salary_raw.is_none()); // mostrarSueldo=false
        assert!(job.description.contains("Funciones:"), "{}", &job.description[..120.min(job.description.len())]);
        assert!(job.description.contains("Modalidad: Híbrido"));
        let sal = item_to_job(with_salary).unwrap();
        assert_eq!(sal.salary_raw.as_deref(), Some("$2.260.001 o más"));
    }
}
