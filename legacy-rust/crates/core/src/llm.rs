//! Cliente FreeLLMAPI (compatible con OpenAI): endpoint local, rotación/failover con
//! `model = auto`, parser JSON tolerante y reintentos con backoff.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use thiserror::Error;

pub const DEFAULT_BASE_URL: &str = "http://localhost:3001/v1";
pub const DEFAULT_MODEL: &str = "auto";

#[derive(Debug, Clone)]
pub struct LlmConfig {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub mock: bool,
    pub timeout_secs: u64,
    pub max_retries: u32,
    pub retry_base_ms: u64,
}

impl Default for LlmConfig {
    fn default() -> Self {
        Self {
            base_url: DEFAULT_BASE_URL.to_string(),
            api_key: String::new(),
            model: DEFAULT_MODEL.to_string(),
            mock: false,
            timeout_secs: 90,
            max_retries: 3,
            retry_base_ms: 600,
        }
    }
}

impl LlmConfig {
    /// Lee `LLM_BASE_URL`, `LLM_API_KEY` y `LLM_MODEL` del entorno.
    pub fn from_env() -> Self {
        let mut cfg = Self::default();
        if let Ok(v) = std::env::var("LLM_BASE_URL") {
            if !v.trim().is_empty() {
                cfg.base_url = v.trim().to_string();
            }
        }
        if let Ok(v) = std::env::var("LLM_API_KEY") {
            cfg.api_key = v.trim().to_string();
        }
        if let Ok(v) = std::env::var("LLM_MODEL") {
            if !v.trim().is_empty() {
                cfg.model = v.trim().to_string();
            }
        }
        cfg
    }

    pub fn with_mock(mut self, mock: bool) -> Self {
        self.mock = mock;
        self
    }

    /// URL completa de chat completions.
    pub fn completions_url(&self) -> String {
        let base = self.base_url.trim().trim_end_matches('/');
        if base.ends_with("/chat/completions") {
            base.to_string()
        } else {
            format!("{base}/chat/completions")
        }
    }
}

#[derive(Debug, Error)]
pub enum LlmError {
    #[error("modo --mock-ai activo: no se llama a FreeLLMAPI")]
    MockMode,
    #[error("no se pudo conectar con FreeLLMAPI ({url}): {cause}")]
    Network { url: String, cause: String },
    #[error("HTTP {status} desde FreeLLMAPI: {body}")]
    Http { status: u16, body: String },
    #[error("respuesta sin contenido utilizable: {0}")]
    EmptyResponse(String),
    #[error("JSON inválido: {0}")]
    Json(String),
    #[error("no se pudo construir el cliente HTTP: {0}")]
    Client(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Serialize)]
struct ChatRequest<'a> {
    model: &'a str,
    messages: &'a [ChatMessage],
    temperature: f32,
    stream: bool,
}

#[derive(Debug, Deserialize)]
struct ChatResponse {
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    choices: Vec<Choice>,
}

#[derive(Debug, Deserialize)]
struct Choice {
    #[serde(default)]
    message: Option<ChoiceMessage>,
    #[serde(default)]
    text: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ChoiceMessage {
    #[serde(default)]
    content: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ChatResult {
    pub content: String,
    pub model_used: String,
}

/// Extrae el primer objeto JSON balanceado de un texto que puede traer:
/// BOM, cercas markdown (` ```json ... ``` `), prosa antes/después, etc.
pub fn extract_json_object(raw: &str) -> Result<String, String> {
    let cleaned = raw.trim_start_matches('\u{feff}').trim();
    if cleaned.is_empty() {
        return Err("respuesta vacía".to_string());
    }

    // Quitar cercas de código markdown si envuelven la respuesta.
    let mut body: &str = cleaned;
    if let Some(start) = body.find("```") {
        let after = &body[start + 3..];
        // Saltar la etiqueta del lenguaje ("json", "JSON", etc.) hasta el primer salto de línea.
        let content_start = match after.find('\n') {
            Some(nl) if !after[..nl].trim().is_empty() && !after[..nl].contains('{') => nl + 1,
            Some(nl) if after[..nl].trim().is_empty() => nl + 1,
            _ => 0,
        };
        let after = &after[content_start..];
        body = match after.rfind("```") {
            Some(end) => &after[..end],
            None => after,
        };
    }

    // Buscar el primer '{' y recorrer respetando strings/escapes hasta balancear.
    let bytes = body.as_bytes();
    let Some(start) = body.find('{') else {
        return Err("no se encontró ningún objeto JSON ('{') en la respuesta".to_string());
    };
    let mut depth: i32 = 0;
    let mut in_string = false;
    let mut escape = false;
    for (idx, ch) in body[start..].char_indices() {
        if in_string {
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    let end = start + idx + ch.len_utf8();
                    return Ok(body[start..end].to_string());
                }
            }
            _ => {}
        }
    }
    let _ = bytes;
    Err("objeto JSON incompleto (llaves sin cerrar)".to_string())
}

/// Parser tolerante: extrae el objeto JSON y lo deserializa al tipo `T`.
pub fn parse_json_tolerant<T: DeserializeOwned>(raw: &str) -> Result<T, LlmError> {
    let json_text = extract_json_object(raw).map_err(LlmError::Json)?;
    serde_json::from_str::<T>(&json_text)
        .map_err(|e| LlmError::Json(format!("{e} (extracto: {})", crate::normalize::truncate_chars(&json_text, 200))))
}

pub struct LlmClient {
    cfg: LlmConfig,
    http: reqwest::blocking::Client,
}

impl LlmClient {
    pub fn new(cfg: LlmConfig) -> Result<Self, LlmError> {
        let http = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(cfg.timeout_secs.max(5)))
            .connect_timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| LlmError::Client(e.to_string()))?;
        Ok(Self { cfg, http })
    }

    pub fn config(&self) -> &LlmConfig {
        &self.cfg
    }

    pub fn is_mock(&self) -> bool {
        self.cfg.mock
    }

    fn backoff(&self, attempt: u32) {
        let base = self.cfg.retry_base_ms;
        if base == 0 {
            return;
        }
        let factor = 3u64.saturating_pow(attempt.min(4));
        let ms = base.saturating_mul(factor).min(15_000);
        std::thread::sleep(Duration::from_millis(ms));
    }

    /// Una llamada HTTP sin reintentos.
    fn chat_once(&self, system: &str, user: &str) -> Result<ChatResult, LlmError> {
        if self.cfg.mock {
            return Err(LlmError::MockMode);
        }
        let url = self.cfg.completions_url();
        let messages = [
            ChatMessage { role: "system".into(), content: system.to_string() },
            ChatMessage { role: "user".into(), content: user.to_string() },
        ];
        let req_body = ChatRequest {
            model: &self.cfg.model,
            messages: &messages,
            temperature: 0.2,
            stream: false,
        };
        let mut req = self.http.post(&url).json(&req_body);
        if !self.cfg.api_key.is_empty() {
            req = req.bearer_auth(&self.cfg.api_key);
        }
        let resp = req.send().map_err(|e| LlmError::Network { url: url.clone(), cause: e.to_string() })?;
        let status = resp.status();
        let text = resp.text().map_err(|e| LlmError::Network { url: url.clone(), cause: e.to_string() })?;
        if !status.is_success() {
            return Err(LlmError::Http {
                status: status.as_u16(),
                body: crate::normalize::truncate_chars(text.trim(), 300),
            });
        }
        let parsed: ChatResponse = serde_json::from_str(&text)
            .map_err(|e| LlmError::Json(format!("respuesta del gateway ilegible: {e}")))?;
        let model_used = parsed
            .model
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| self.cfg.model.clone());
        let content = parsed
            .choices
            .into_iter()
            .next()
            .and_then(|c| c.message.and_then(|m| m.content).or(c.text))
            .unwrap_or_default();
        if content.trim().is_empty() {
            return Err(LlmError::EmptyResponse(text.chars().take(200).collect()));
        }
        Ok(ChatResult { content, model_used })
    }

    /// Llamada de chat con reintentos y backoff.
    pub fn chat(&self, system: &str, user: &str) -> Result<ChatResult, LlmError> {
        let mut last_err: Option<LlmError> = None;
        for attempt in 0..=self.cfg.max_retries {
            match self.chat_once(system, user) {
                Ok(r) => return Ok(r),
                Err(LlmError::MockMode) => return Err(LlmError::MockMode),
                Err(e) => {
                    last_err = Some(e);
                    if attempt < self.cfg.max_retries {
                        self.backoff(attempt);
                    }
                }
            }
        }
        Err(last_err.unwrap_or_else(|| LlmError::EmptyResponse("sin intentos".into())))
    }

    /// Chat que exige JSON válido: reintenta con backoff si la respuesta no parsea.
    /// Devuelve `(valor, modelo_que_respondió)`.
    pub fn chat_json<T: DeserializeOwned>(
        &self,
        system: &str,
        user: &str,
    ) -> Result<(T, String), LlmError> {
        if self.cfg.mock {
            return Err(LlmError::MockMode);
        }
        let mut last_err: Option<LlmError> = None;
        for attempt in 0..=self.cfg.max_retries {
            match self.chat_once(system, user) {
                Ok(res) => match parse_json_tolerant::<T>(&res.content) {
                    Ok(value) => return Ok((value, res.model_used)),
                    Err(e) => last_err = Some(e),
                },
                Err(LlmError::MockMode) => return Err(LlmError::MockMode),
                Err(e) => last_err = Some(e),
            }
            if attempt < self.cfg.max_retries {
                self.backoff(attempt);
            }
        }
        Err(last_err.unwrap_or_else(|| LlmError::EmptyResponse("sin intentos".into())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Debug, Deserialize, PartialEq)]
    struct Mini {
        answer: i64,
        text: String,
    }

    #[test]
    fn url_de_completions() {
        let mut cfg = LlmConfig::default();
        assert_eq!(cfg.completions_url(), "http://localhost:3001/v1/chat/completions");
        cfg.base_url = "http://127.0.0.1:8080/v1/".into();
        assert_eq!(cfg.completions_url(), "http://127.0.0.1:8080/v1/chat/completions");
        cfg.base_url = "http://x/v1/chat/completions".into();
        assert_eq!(cfg.completions_url(), "http://x/v1/chat/completions");
    }

    #[test]
    fn extrae_json_con_cercas_y_prosa() {
        let raw = "Claro, aquí está el análisis:\n```json\n{\"answer\": 42, \"text\": \"hola \\\"mundo\\\" }\"}\n```\nEspero que sirva.";
        let v: Mini = parse_json_tolerant(raw).unwrap();
        assert_eq!(v.answer, 42);
        assert_eq!(v.text, "hola \"mundo\" }");
    }

    #[test]
    fn extrae_json_con_prosa_alrededor_y_bom() {
        let raw = "\u{feff}Resultado: {\"answer\": 7, \"text\": \"llaves {anidadas} ok\"} fin.";
        let v: Mini = parse_json_tolerant(raw).unwrap();
        assert_eq!(v.answer, 7);
        assert_eq!(v.text, "llaves {anidadas} ok");
    }

    #[test]
    fn objeto_incompleto_o_ausente_falla() {
        assert!(extract_json_object("no hay json aquí").is_err());
        assert!(extract_json_object("{\"a\": 1").is_err());
        assert!(parse_json_tolerant::<Mini>("{\"answer\": \"no número\"}").is_err());
    }

    #[test]
    fn mock_no_llama_a_la_red() {
        let cfg = LlmConfig::default().with_mock(true);
        let client = LlmClient::new(cfg).unwrap();
        assert!(matches!(client.chat("s", "u"), Err(LlmError::MockMode)));
        assert!(matches!(client.chat_json::<Mini>("s", "u"), Err(LlmError::MockMode)));
    }

    #[test]
    fn error_de_red_se_reporta_sin_panico() {
        let mut cfg = LlmConfig::default();
        cfg.base_url = "http://127.0.0.1:1/v1".into();
        cfg.max_retries = 0;
        cfg.timeout_secs = 5;
        let client = LlmClient::new(cfg).unwrap();
        let err = client.chat_json::<Mini>("s", "u").unwrap_err();
        assert!(matches!(err, LlmError::Network { .. } | LlmError::Http { .. }));
    }

    /// Lee una petición HTTP/1.1 completa (cabeceras + cuerpo) de un stream TCP.
    fn leer_peticion(stream: &mut std::net::TcpStream) -> String {
        use std::io::Read;
        let mut buf: Vec<u8> = Vec::new();
        let mut tmp = [0u8; 2048];
        loop {
            let n = stream.read(&mut tmp).unwrap();
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&tmp[..n]);
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&buf[..pos]).to_ascii_lowercase();
                let cl = head
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length:"))
                    .and_then(|v| v.trim().parse::<usize>().ok())
                    .unwrap_or(0);
                if buf.len() - (pos + 4) >= cl {
                    break;
                }
            }
        }
        String::from_utf8_lossy(&buf).to_string()
    }

    fn responder_json(stream: &mut std::net::TcpStream, body: &str) {
        use std::io::Write;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        stream.write_all(resp.as_bytes()).unwrap();
        stream.flush().unwrap();
    }

    /// Servidor local compatible con OpenAI: valida el request real (ruta, Bearer,
    /// modelo), responde basura la primera vez y JSON en cercas la segunda.
    #[test]
    fn cliente_http_real_reintenta_json_invalido_y_registra_modelo() {
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            for intento in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let req = leer_peticion(&mut stream);
                assert!(
                    req.starts_with("POST /v1/chat/completions "),
                    "ruta inesperada: {}",
                    &req[..req.len().min(80)]
                );
                let low = req.to_ascii_lowercase();
                assert!(low.contains("authorization: bearer sk-test"), "falta Bearer");
                assert!(low.contains("\"model\":\"auto\""), "falta el modelo en el cuerpo");
                assert!(req.contains("sys") && req.contains("user"), "faltan los mensajes");
                let content = if intento == 0 {
                    "esto no es JSON".to_string()
                } else {
                    "```json\n{\"answer\": 42, \"text\": \"hola\"}\n```".to_string()
                };
                let body = serde_json::json!({
                    "id": "chatcmpl-test",
                    "object": "chat.completion",
                    "model": "gw/modelo-real",
                    "choices": [{
                        "index": 0,
                        "message": {"role": "assistant", "content": content},
                        "finish_reason": "stop"
                    }]
                })
                .to_string();
                responder_json(&mut stream, &body);
            }
        });

        let mut cfg = LlmConfig::default();
        cfg.base_url = format!("http://{addr}/v1");
        cfg.api_key = "sk-test".into();
        cfg.model = "auto".into();
        cfg.max_retries = 1;
        cfg.retry_base_ms = 0;
        let client = LlmClient::new(cfg).unwrap();
        let (v, model) = client.chat_json::<Mini>("sys", "user").unwrap();
        assert_eq!(v, Mini { answer: 42, text: "hola".into() });
        assert_eq!(model, "gw/modelo-real");
        handle.join().unwrap();
    }
}
