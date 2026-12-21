use thiserror::Error;

#[derive(Debug, Error)]
pub enum ScraperError {
    #[error("HTTP {status} en {url}: {snippet}")]
    Http {
        status: u16,
        url: String,
        snippet: String,
    },
    #[error("error de red en {url}: {cause}")]
    Network { url: String, cause: String },
    #[error("el portal bloqueó la solicitud (anti-bot) en {url}: {detail}")]
    Blocked { url: String, detail: String },
    #[error("no se pudo interpretar la respuesta de {0}: {1}")]
    Parse(String, String),
    #[error("portal no disponible: {0}")]
    Unavailable(String),
    #[error("error del worker Playwright: {0}")]
    Worker(String),
    #[error("error inesperado: {0}")]
    Other(String),
}
