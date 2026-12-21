//! Cliente HTTP compartido por los conectores (User-Agent de navegador real,
//! detección de páginas de challenge/anti-bot y errores con contexto).

use crate::error::ScraperError;
use std::time::Duration;

pub const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Clone)]
pub struct Http {
    client: reqwest::blocking::Client,
}

fn snippet(text: &str, max: usize) -> String {
    let clean: String = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if clean.chars().count() <= max {
        clean
    } else {
        clean.chars().take(max).collect::<String>() + "…"
    }
}

/// Detecta páginas típicas de challenge / bloqueo anti-bot.
pub fn looks_blocked(body: &str) -> Option<&'static str> {
    let lower = body.to_ascii_lowercase();
    let markers = [
        ("just a moment", "Cloudflare: «Just a moment…»"),
        ("attention required! | cloudflare", "Cloudflare: «Attention Required»"),
        ("cf-chl", "Cloudflare challenge"),
        ("challenge-platform", "Cloudflare challenge platform"),
        ("captcha-delivery", "DataDome captcha"),
        ("verify you are human", "verificación anti-bot"),
        ("unusual traffic", "tráfico inusual (rate limit)"),
        ("security check", "chequeo de seguridad"),
    ];
    for (m, label) in markers {
        if lower.contains(m) {
            return Some(label);
        }
    }
    None
}

impl Http {
    pub fn new() -> Result<Self, ScraperError> {
        let client = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(25))
            .connect_timeout(Duration::from_secs(10))
            .user_agent(BROWSER_UA)
            .redirect(reqwest::redirect::Policy::limited(8))
            .build()
            .map_err(|e| ScraperError::Other(format!("no se pudo crear cliente HTTP: {e}")))?;
        Ok(Self { client })
    }

    fn build_get(&self, url: &str, referer: Option<&str>) -> reqwest::blocking::RequestBuilder {
        let mut req = self
            .client
            .get(url)
            .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
            .header("Accept-Language", "es-CL,es;q=0.9,en;q=0.7");
        if let Some(r) = referer {
            req = req.header("Referer", r);
        }
        req
    }

    /// GET que devuelve texto; clasifica bloqueos anti-bot y errores HTTP.
    pub fn get_text(&self, url: &str, referer: Option<&str>) -> Result<String, ScraperError> {
        let resp = self
            .build_get(url, referer)
            .send()
            .map_err(|e| ScraperError::Network {
                url: url.to_string(),
                cause: e.to_string(),
            })?;
        let status = resp.status();
        let body = resp.text().unwrap_or_default();
        if status.as_u16() == 403 || status.as_u16() == 429 || status.as_u16() == 503 {
            let detail = looks_blocked(&body).unwrap_or("posible rate limit / bloqueo");
            return Err(ScraperError::Blocked {
                url: url.to_string(),
                detail: format!("HTTP {} ({detail})", status.as_u16()),
            });
        }
        if !status.is_success() {
            return Err(ScraperError::Http {
                status: status.as_u16(),
                url: url.to_string(),
                snippet: snippet(&body, 160),
            });
        }
        if let Some(marker) = looks_blocked(&body) {
            return Err(ScraperError::Blocked {
                url: url.to_string(),
                detail: marker.to_string(),
            });
        }
        Ok(body)
    }

    /// GET que devuelve JSON.
    pub fn get_json<T: serde::de::DeserializeOwned>(
        &self,
        url: &str,
        referer: Option<&str>,
    ) -> Result<T, ScraperError> {
        let resp = self
            .build_get(url, referer)
            .header("Accept", "application/json, text/plain, */*")
            .send()
            .map_err(|e| ScraperError::Network {
                url: url.to_string(),
                cause: e.to_string(),
            })?;
        let status = resp.status();
        let body = resp.text().unwrap_or_default();
        if status.as_u16() == 403 || status.as_u16() == 429 || status.as_u16() == 503 {
            let detail = looks_blocked(&body).unwrap_or("posible rate limit / bloqueo");
            return Err(ScraperError::Blocked {
                url: url.to_string(),
                detail: format!("HTTP {} ({detail})", status.as_u16()),
            });
        }
        if !status.is_success() {
            return Err(ScraperError::Http {
                status: status.as_u16(),
                url: url.to_string(),
                snippet: snippet(&body, 160),
            });
        }
        serde_json::from_str::<T>(&body).map_err(|e| {
            ScraperError::Parse(
                url.to_string(),
                format!("JSON inválido: {e}; inicio: {}", snippet(&body, 140)),
            )
        })
    }

    /// POST JSON que devuelve JSON.
    pub fn post_json<B: serde::Serialize, T: serde::de::DeserializeOwned>(
        &self,
        url: &str,
        body: &B,
        referer: Option<&str>,
        origin: Option<&str>,
    ) -> Result<T, ScraperError> {
        let mut req = self
            .client
            .post(url)
            .header("Accept", "application/json, text/plain, */*")
            .header("Accept-Language", "es-CL,es;q=0.9,en;q=0.7")
            .header("Content-Type", "application/json")
            .json(body);
        if let Some(r) = referer {
            req = req.header("Referer", r);
        }
        if let Some(o) = origin {
            req = req.header("Origin", o);
        }
        let resp = req.send().map_err(|e| ScraperError::Network {
            url: url.to_string(),
            cause: e.to_string(),
        })?;
        let status = resp.status();
        let text = resp.text().unwrap_or_default();
        if !status.is_success() {
            let detail = looks_blocked(&text).unwrap_or("respuesta no exitosa");
            return Err(ScraperError::Http {
                status: status.as_u16(),
                url: url.to_string(),
                snippet: format!("{detail}: {}", snippet(&text, 140)),
            });
        }
        serde_json::from_str::<T>(&text).map_err(|e| {
            ScraperError::Parse(
                url.to_string(),
                format!("JSON inválido: {e}; inicio: {}", snippet(&text, 140)),
            )
        })
    }
}
