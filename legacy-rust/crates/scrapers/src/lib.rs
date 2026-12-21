//! Conectores de portales chilenos de empleo (`cl-job-radar-scrapers`).
//!
//! Contrato: cada portal implementa [`JobScraper`]; el orquestador los ejecuta en
//! hilos independientes y captura los errores sin detener el resto del barrido.
//! - Grupo 1: Computrabajo, Chiletrabajos, Laborum, Bumeran, Trabajando.cl.
//! - Grupo 2: Get on Board, BNE, Empleos Públicos, Indeed Chile, LinkedIn Jobs Chile.
//!
//! Laborum, Bumeran e Indeed requieren navegador real y delegan en
//! `worker/pw_worker.py` vía [`worker::run_worker`].

pub mod connectors;
pub mod error;
pub mod http;
pub mod mock;
pub mod util;
pub mod worker;

pub use error::ScraperError;

use cl_job_radar_core::{ScrapedJob, SearchQuery};

/// Contrato común de todos los portales.
pub trait JobScraper: Send + Sync {
    /// Identificador estable usado en la GUI, la BD (`jobs.source`) y la CLI.
    fn id(&self) -> &'static str;
    /// Nombre legible para la interfaz.
    fn display_name(&self) -> &'static str;
    /// Grupo del encargo: 1 (búsqueda general) o 2 (técnico / público / internacional).
    fn group(&self) -> u8;
    /// `true` si el conector necesita el worker Playwright (navegador real).
    fn needs_browser(&self) -> bool {
        false
    }
    /// Ejecuta la búsqueda para cada keyword de `query` (tope `max_results` por keyword).
    fn search(&self, query: &SearchQuery) -> Result<Vec<ScrapedJob>, ScraperError>;
}

/// Metadatos de un portal para listarlo en la GUI/CLI sin instanciarlo.
#[derive(Debug, Clone, Copy)]
pub struct PortalInfo {
    pub id: &'static str,
    pub display_name: &'static str,
    pub group: u8,
    pub needs_browser: bool,
}

/// Catálogo completo en orden de presentación (Grupo 1 y luego Grupo 2).
pub const PORTALS: &[PortalInfo] = &[
    PortalInfo { id: "computrabajo", display_name: "Computrabajo Chile", group: 1, needs_browser: false },
    PortalInfo { id: "chiletrabajos", display_name: "Chiletrabajos", group: 1, needs_browser: false },
    PortalInfo { id: "laborum", display_name: "Laborum", group: 1, needs_browser: true },
    PortalInfo { id: "bumeran", display_name: "Bumeran", group: 1, needs_browser: true },
    PortalInfo { id: "trabajando", display_name: "Trabajando.cl", group: 1, needs_browser: false },
    PortalInfo { id: "getonbrd", display_name: "Get on Board", group: 2, needs_browser: false },
    PortalInfo { id: "bne", display_name: "Bolsa Nacional de Empleo (BNE)", group: 2, needs_browser: false },
    PortalInfo { id: "empleospublicos", display_name: "Empleos Públicos", group: 2, needs_browser: false },
    PortalInfo { id: "indeed", display_name: "Indeed Chile", group: 2, needs_browser: true },
    PortalInfo { id: "linkedin", display_name: "LinkedIn Jobs Chile", group: 2, needs_browser: false },
];

pub fn portal_info(id: &str) -> Option<&'static PortalInfo> {
    PORTALS.iter().find(|p| p.id == id)
}

/// Crea el conector correspondiente a `id` (sin ejecutar búsquedas).
pub fn create_scraper(id: &str) -> Result<Box<dyn JobScraper>, ScraperError> {
    Ok(match id {
        "computrabajo" => Box::new(connectors::computrabajo::Computrabajo::new()?),
        "chiletrabajos" => Box::new(connectors::chiletrabajos::Chiletrabajos::new()?),
        "trabajando" => Box::new(connectors::trabajando::Trabajando::new()?),
        "getonbrd" => Box::new(connectors::getonbrd::GetOnBoard::new()?),
        "bne" => Box::new(connectors::bne::Bne::new()?),
        "empleospublicos" => Box::new(connectors::empleospublicos::EmpleosPublicos::new()?),
        "linkedin" => Box::new(connectors::linkedin::LinkedIn::new()?),
        "laborum" => Box::new(connectors::PlaywrightPortal::new("laborum", "Laborum", 1, "laborum")),
        "bumeran" => Box::new(connectors::PlaywrightPortal::new("bumeran", "Bumeran", 1, "bumeran")),
        "indeed" => Box::new(connectors::PlaywrightPortal::new("indeed", "Indeed Chile", 2, "indeed")),
        other => return Err(ScraperError::Unavailable(format!("portal desconocido: {other}"))),
    })
}

/// Crea todos los conectores del catálogo.
pub fn create_all() -> Vec<Box<dyn JobScraper>> {
    PORTALS
        .iter()
        .filter_map(|p| create_scraper(p.id).ok())
        .collect()
}

/// Portales seleccionados por `ids` (si `ids` está vacío, todos).
pub fn create_selected(ids: &[String]) -> Vec<Box<dyn JobScraper>> {
    let wanted: Vec<&str> = if ids.is_empty() {
        PORTALS.iter().map(|p| p.id).collect()
    } else {
        ids.iter().map(|s| s.as_str()).collect()
    };
    wanted
        .into_iter()
        .filter_map(|id| create_scraper(id).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogo_coherente() {
        assert_eq!(PORTALS.len(), 10);
        assert_eq!(PORTALS.iter().filter(|p| p.group == 1).count(), 5);
        assert_eq!(PORTALS.iter().filter(|p| p.group == 2).count(), 5);
        for p in PORTALS {
            let s = create_scraper(p.id).expect("conector");
            assert_eq!(s.id(), p.id);
            assert_eq!(s.display_name(), p.display_name);
            assert_eq!(s.group(), p.group);
            assert_eq!(s.needs_browser(), p.needs_browser, "{}", p.id);
            assert_eq!(portal_info(p.id).unwrap().id, p.id);
        }
        assert!(create_scraper("inexistente").is_err());
        assert_eq!(create_all().len(), 10);
    }

    #[test]
    fn seleccion_respeta_ids_y_vacio_es_todos() {
        assert_eq!(create_selected(&[]).len(), 10);
        let some = create_selected(&["bne".into(), "computrabajo".into(), "nope".into()]);
        let ids: Vec<&str> = some.iter().map(|s| s.id()).collect();
        assert_eq!(ids, vec!["bne", "computrabajo"]);
    }
}
