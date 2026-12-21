//! Puente hacia el worker Playwright en Python (`worker/pw_worker.py`) para los
//! portales con protección anti-bot (Laborum/Bumeran, Indeed).

use crate::error::ScraperError;
use cl_job_radar_core::ScrapedJob;
use serde::Deserialize;
use std::path::PathBuf;
use std::process::Command;

#[derive(Debug, Deserialize)]
struct WorkerOutput {
    #[serde(default)]
    jobs: Vec<ScrapedJob>,
    #[serde(default)]
    error: Option<String>,
}

fn truncate(s: &str, max: usize) -> String {
    let clean = s.trim();
    if clean.chars().count() <= max {
        clean.to_string()
    } else {
        clean.chars().take(max).collect::<String>() + "…"
    }
}

/// Localiza `worker/pw_worker.py`: variable `CLJR_WORKER_SCRIPT`, junto al ejecutable,
/// en el directorio actual o en el árbol del repositorio.
pub fn worker_script_path() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("CLJR_WORKER_SCRIPT") {
        let p = PathBuf::from(p.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("worker").join("pw_worker.py"));
            candidates.push(dir.join("pw_worker.py"));
            // target/debug/cl-job-radar -> raíz del repo
            if let Some(root) = dir.parent().and_then(|p| p.parent()).and_then(|p| p.parent()) {
                candidates.push(root.join("worker").join("pw_worker.py"));
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("worker").join("pw_worker.py"));
    }
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("worker")
            .join("pw_worker.py"),
    );
    candidates.into_iter().find(|p| p.is_file())
}

fn python_candidates() -> Vec<String> {
    if let Ok(py) = std::env::var("CLJR_PYTHON") {
        let py = py.trim().to_string();
        if !py.is_empty() {
            return vec![py];
        }
    }
    if cfg!(windows) {
        vec!["python".to_string(), "py".to_string()]
    } else {
        vec!["python3".to_string(), "python".to_string()]
    }
}

/// Ejecuta el worker para un portal y un término de búsqueda; devuelve los avisos.
pub fn run_worker(portal: &str, query: &str, max: usize) -> Result<Vec<ScrapedJob>, ScraperError> {
    let script = worker_script_path().ok_or_else(|| {
        ScraperError::Unavailable(
            "no se encontró worker/pw_worker.py (define CLJR_WORKER_SCRIPT o ejecuta desde la raíz del repositorio)".into(),
        )
    })?;
    let mut last_spawn_err: Option<String> = None;
    for python in python_candidates() {
        let output = Command::new(&python)
            .arg(&script)
            .arg("--portal")
            .arg(portal)
            .arg("--query")
            .arg(query)
            .arg("--max")
            .arg(max.to_string())
            .output();
        let output = match output {
            Ok(o) => o,
            Err(e) => {
                last_spawn_err = Some(format!("{python}: {e}"));
                continue;
            }
        };
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        // El worker imprime una única línea JSON (puede haber logs antes en stderr).
        let parsed: Option<WorkerOutput> = serde_json::from_str(stdout.trim())
            .ok()
            .or_else(|| {
                stdout
                    .lines()
                    .rev()
                    .find_map(|l| serde_json::from_str::<WorkerOutput>(l.trim()).ok())
            });
        match parsed {
            Some(out) => {
                if let Some(err) = out.error {
                    if out.jobs.is_empty() {
                        return Err(ScraperError::Worker(err));
                    }
                    return Ok(out.jobs);
                }
                return Ok(out.jobs);
            }
            None => {
                return Err(ScraperError::Worker(format!(
                    "el worker no devolvió JSON válido (código {:?}). stderr: {} | stdout: {}",
                    output.status.code(),
                    truncate(&stderr, 300),
                    truncate(&stdout, 200)
                )));
            }
        }
    }
    Err(ScraperError::Worker(format!(
        "no se pudo ejecutar Python ({}) ni el worker Playwright: {}. Instala Python + `pip install playwright` + `playwright install chromium` y define CLJR_PYTHON si es necesario.",
        python_candidates().join(", "),
        last_spawn_err.unwrap_or_else(|| "sin detalle".into())
    )))
}
