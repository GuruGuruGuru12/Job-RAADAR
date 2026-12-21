//! Argumentos de línea de comandos y modo headless (`--scan-once`).

use crate::orchestrator::{run_scan, ScanConfig, ScanEvent};
use anyhow::{anyhow, bail, Result};
use cl_job_radar_core::db::Database;
use cl_job_radar_core::llm::LlmConfig;
use cl_job_radar_core::models::{SearchFilters, VerifiedModality};
use cl_job_radar_scrapers::{portal_info, PORTALS};
use std::path::PathBuf;

pub const HELP: &str = r#"cl-job-radar — radar de ofertas de empleo en Chile con verificación de remoto real

USO:
    cl-job-radar [OPCIONES]

OPCIONES:
    --mock-ai             No llama a FreeLLMAPI: evaluación y CV con IA simulada local.
    --mock-scrape         Usa avisos de ejemplo locales en vez de consultar los portales.
    --scan-once           Ejecuta un barrido headless, imprime el resumen y termina.
    --eval-only           Con --scan-once: solo reevalúa ofertas pendientes (sin scrapear).
    --list-portals        Lista los portales disponibles y termina.
    --db <ruta>           Base SQLite (por defecto: jobs.db).
    --api-key <clave>     API key para FreeLLMAPI (se guarda y persiste).
    --base-url <url>      URL base de FreeLLMAPI (por defecto: $LLM_BASE_URL o http://localhost:31415/v1).
    --model <modelo>      Modelo a solicitar (por defecto: $LLM_MODEL o auto).
    --portals <a,b,..>    (Con --scan-once) portales a consultar; por defecto todos.
    --keywords <a,b,..>   (Con --scan-once) palabras clave; por defecto "programador".
    --max <n>             (Con --scan-once) tope de avisos por portal y keyword (por defecto 12).
    -h, --help            Muestra esta ayuda.

VARIABLES DE ENTORNO:
    LLM_BASE_URL          Endpoint compatible con OpenAI de FreeLLMAPI.
    LLM_API_KEY           API key (se envía como Bearer; se puede usar con --api-key).
    LLM_MODEL             Modelo (por defecto "auto").
    CLJR_PYTHON           Intérprete Python del worker Playwright (por defecto python3/python).
    CLJR_WORKER_SCRIPT    Ruta explícita a worker/pw_worker.py.

Sin --scan-once ni --list-portals se abre la interfaz gráfica (egui/eframe).
"#;

#[derive(Debug, Clone)]
pub struct Cli {
    pub mock_ai: bool,
    pub mock_scrape: bool,
    pub scan_once: bool,
    pub eval_only: bool,
    pub list_portals: bool,
    pub help: bool,
    pub db: PathBuf,
    pub api_key: Option<String>,
    pub base_url: Option<String>,
    pub model: Option<String>,
    pub portals: Option<Vec<String>>,
    pub keywords: Option<Vec<String>>,
    pub max: Option<usize>,
}

impl Default for Cli {
    fn default() -> Self {
        Self {
            mock_ai: false,
            mock_scrape: false,
            scan_once: false,
            eval_only: false,
            list_portals: false,
            help: false,
            db: PathBuf::from("jobs.db"),
            api_key: None,
            base_url: None,
            model: None,
            portals: None,
            keywords: None,
            max: None,
        }
    }
}

impl Cli {
    pub fn llm_config(&self) -> LlmConfig {
        let mut cfg = LlmConfig::from_env();
        if self.mock_ai {
            cfg.mock = true;
        }
        if let Some(url) = &self.base_url {
            if !url.trim().is_empty() {
                cfg.base_url = url.trim().to_string();
            }
        }
        if let Some(model) = &self.model {
            if !model.trim().is_empty() {
                cfg.model = model.trim().to_string();
            }
        }
        if let Some(api_key) = &self.api_key {
            if !api_key.trim().is_empty() {
                cfg.api_key = api_key.trim().to_string();
            }
        }
        cfg
    }

    /// Filtros iniciales derivados de la CLI (para `--scan-once`).
    pub fn scan_filters(&self) -> SearchFilters {
        let mut f = SearchFilters::default();
        if let Some(k) = &self.keywords {
            f.keywords = k.clone();
        }
        if let Some(p) = &self.portals {
            f.portals = p.clone();
        }
        if let Some(m) = self.max {
            f.max_per_portal = m.max(1);
        }
        f
    }
}

fn split_list(raw: &str) -> Vec<String> {
    raw.split([',', ';', '\n'])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn need_value(flag: &str, inline: Option<&str>, it: &mut dyn Iterator<Item = String>) -> Result<String> {
    if let Some(v) = inline {
        return Ok(v.to_string());
    }
    match it.next() {
        Some(v) => Ok(v),
        None => Err(anyhow!("falta el valor para {flag}")),
    }
}

/// Parsea los argumentos (sin el nombre del ejecutable).
pub fn parse_args<I: IntoIterator<Item = String>>(args: I) -> Result<Cli> {
    let mut cli = Cli::default();
    let mut it = args.into_iter();
    while let Some(arg) = it.next() {
        let (flag, inline) = match arg.split_once('=') {
            Some((f, v)) if f.starts_with("--") => (f.to_string(), Some(v.to_string())),
            _ => (arg.clone(), None),
        };
        match flag.as_str() {
            "-h" | "--help" => cli.help = true,
            "--mock-ai" => cli.mock_ai = true,
            "--mock-scrape" => cli.mock_scrape = true,
            "--scan-once" => cli.scan_once = true,
            "--eval-only" => cli.eval_only = true,
            "--list-portals" => cli.list_portals = true,
            "--db" => cli.db = PathBuf::from(need_value("--db", inline.as_deref(), &mut it)?),
            "--api-key" => cli.api_key = Some(need_value("--api-key", inline.as_deref(), &mut it)?),
            "--base-url" => cli.base_url = Some(need_value("--base-url", inline.as_deref(), &mut it)?),
            "--model" => cli.model = Some(need_value("--model", inline.as_deref(), &mut it)?),
            "--portals" => {
                let raw = need_value("--portals", inline.as_deref(), &mut it)?;
                let list = split_list(&raw);
                if list.is_empty() {
                    bail!("--portals no puede estar vacío");
                }
                cli.portals = Some(list);
            }
            "--keywords" => {
                let raw = need_value("--keywords", inline.as_deref(), &mut it)?;
                let list = split_list(&raw);
                if list.is_empty() {
                    bail!("--keywords no puede estar vacío");
                }
                cli.keywords = Some(list);
            }
            "--max" => {
                let raw = need_value("--max", inline.as_deref(), &mut it)?;
                let n: usize = raw
                    .trim()
                    .parse()
                    .map_err(|_| anyhow!("--max debe ser un entero positivo (recibido: {raw})"))?;
                if n == 0 {
                    bail!("--max debe ser mayor que 0");
                }
                cli.max = Some(n);
            }
            other => bail!("opción desconocida: {other}\n\nUsa --help para ver las opciones disponibles."),
        }
    }
    Ok(cli)
}

/// Imprime el catálogo de portales.
pub fn print_portals() {
    println!("Portales disponibles ({}):\n", PORTALS.len());
    println!("{:<16} {:<7} {:<32} {}", "ID", "GRUPO", "NOMBRE", "NAVEGADOR");
    println!("{}", "-".repeat(72));
    for p in PORTALS {
        println!(
            "{:<16} {:<7} {:<32} {}",
            p.id,
            p.group,
            p.display_name,
            if p.needs_browser { "sí (Playwright)" } else { "no (HTTP)" }
        );
    }
    println!();
    println!("Grupo 1: búsqueda general · Grupo 2: técnico / público / internacional");
}

/// Ejecuta `--scan-once`: barrido headless con resumen impreso en consola.
pub fn run_scan_once(cli: &Cli) -> Result<i32> {
    let filters = cli.scan_filters();
    for id in &filters.portals {
        if portal_info(id).is_none() {
            bail!("portal desconocido: {id}. Usa --list-portals para ver los ids válidos.");
        }
    }
    if filters.keywords.is_empty() && !cli.eval_only {
        bail!("debes indicar al menos una palabra clave (--keywords)");
    }
    let llm = cli.llm_config();
    let cfg = ScanConfig {
        db_path: cli.db.clone(),
        filters: filters.clone(),
        llm: llm.clone(),
        mock_scrape: cli.mock_scrape,
        eval_only: cli.eval_only,
    };
    println!(
        "cl-job-radar · barrido headless · base: {} · IA: {}",
        cli.db.display(),
        if llm.mock {
            "mock local (--mock-ai)".to_string()
        } else {
            format!("FreeLLMAPI {} (modelo {})", llm.base_url, llm.model)
        }
    );
    if cli.mock_scrape && !cli.eval_only {
        println!("Modo --mock-scrape activo: se usarán avisos de ejemplo locales.");
    }
    println!();

    let mut summary_opt = None;
    let mut fatal: Option<String> = None;
    {
        let mut emit = |ev: ScanEvent| match ev {
            ScanEvent::Log(line) => println!("{line}"),
            ScanEvent::Finished(summary) => {
                summary_opt = Some(summary);
            }
            ScanEvent::Stage(_) | ScanEvent::Progress { .. } | ScanEvent::JobsChanged => {}
        };
        match run_scan(&cfg, &mut emit) {
            Ok(s) => summary_opt = Some(s),
            Err(e) => fatal = Some(format!("{e:#}")),
        }
    }
    if let Some(err) = fatal {
        eprintln!("\nERROR: {err}");
        return Ok(1);
    }

    let Some(summary) = summary_opt else {
        eprintln!("\nERROR: el barrido terminó sin resumen.");
        return Ok(1);
    };

    println!();
    println!("=== Resumen ===");
    println!("{}", summary.headline());
    if !summary.eval_only {
        println!(
            "Avisos obtenidos: {} · nuevos: {} · fusionados con existentes: {} · descartados por filtros: {}",
            summary.scraped, summary.inserted, summary.merged, summary.filtered
        );
    }
    println!(
        "Evaluación IA: {} evaluadas · {} con error (quedan pendientes)",
        summary.evaluated, summary.eval_failed
    );
    if !summary.errors.is_empty() {
        println!("\nErrores / avisos ({}):", summary.errors.len());
        for e in summary.errors.iter().take(20) {
            println!("  - {e}");
        }
        if summary.errors.len() > 20 {
            println!("  … y {} más", summary.errors.len() - 20);
        }
    }

    // Estado actual de la base.
    match Database::open(&cli.db) {
        Ok(db) => match db.all_jobs() {
            Ok(jobs) => {
                let pending = jobs.iter().filter(|j| j.eval_status != "evaluated").count();
                let mut counts: Vec<(VerifiedModality, usize)> = Vec::new();
                for m in [
                    VerifiedModality::RealRemote,
                    VerifiedModality::FakeRemote,
                    VerifiedModality::Hybrid,
                    VerifiedModality::Onsite,
                    VerifiedModality::Unclear,
                ] {
                    let n = jobs.iter().filter(|j| j.verified_modality == Some(m)).count();
                    counts.push((m, n));
                }
                let none = jobs.iter().filter(|j| j.verified_modality.is_none()).count();
                println!("\nBase de datos: {} · {} ofertas en total", cli.db.display(), jobs.len());
                println!(
                    "Modalidades: {}",
                    counts
                        .iter()
                        .map(|(m, n)| format!("{} {}", m.badge(), n))
                        .collect::<Vec<_>>()
                        .join(" · ")
                );
                if none > 0 || pending > 0 {
                    println!("Sin clasificar: {none} · pendientes de evaluación: {pending}");
                }
            }
            Err(e) => println!("\nNo se pudo releer la base {}: {e}", cli.db.display()),
        },
        Err(e) => println!("\nNo se pudo abrir la base {}: {e}", cli.db.display()),
    }
    Ok(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<Cli> {
        parse_args(args.iter().map(|s| s.to_string()))
    }

    #[test]
    fn parsea_flags_basicos() {
        let cli = parse(&["--mock-ai", "--mock-scrape", "--scan-once", "--db", "x.db", "--base-url=http://h:1/v1", "--model", "m1"]).unwrap();
        assert!(cli.mock_ai && cli.mock_scrape && cli.scan_once);
        assert_eq!(cli.db, PathBuf::from("x.db"));
        assert_eq!(cli.base_url.as_deref(), Some("http://h:1/v1"));
        assert_eq!(cli.model.as_deref(), Some("m1"));
        let llm = cli.llm_config();
        assert!(llm.mock);
        assert_eq!(llm.base_url, "http://h:1/v1");
        assert_eq!(llm.model, "m1");
    }

    #[test]
    fn parsea_listas_y_errores() {
        let cli = parse(&["--portals", "bne, computrabajo", "--keywords=rust;programador", "--max", "3"]).unwrap();
        assert_eq!(cli.portals.unwrap(), vec!["bne", "computrabajo"]);
        assert_eq!(cli.keywords.unwrap(), vec!["rust", "programador"]);
        assert_eq!(cli.max, Some(3));
        assert!(parse(&["--inexistente"]).is_err());
        assert!(parse(&["--db"]).is_err());
        assert!(parse(&["--max", "0"]).is_err());
        assert!(parse(&["--portals", " , "]).is_err());
        assert!(parse(&["--help"]).unwrap().help);
    }

    #[test]
    fn filtros_iniciales_respetan_defaults() {
        let cli = parse(&[]).unwrap();
        let f = cli.scan_filters();
        assert_eq!(f.keywords, vec!["programador"]);
        assert!(f.portals.is_empty());
        assert_eq!(f.max_per_portal, 12);
    }
}
