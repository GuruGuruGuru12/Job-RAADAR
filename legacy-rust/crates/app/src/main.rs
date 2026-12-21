//! cl-job-radar: radar de ofertas de empleo en Chile con verificación estricta
//! de trabajo remoto, análisis con IA y adaptación de CV preservando formato.
//!
//! Un solo binario:
//! - sin flags abre la interfaz gráfica (egui/eframe);
//! - `--scan-once` ejecuta un barrido headless e imprime el resumen;
//! - `--list-portals` muestra el catálogo de portales;
//! - `--help` describe las opciones.

mod cli;
mod gui;
mod orchestrator;

use anyhow::Result;
use cl_job_radar_core::db::Database;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match run(args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("error: {e:#}");
            1
        }
    };
    std::process::exit(code);
}

fn run(args: Vec<String>) -> Result<i32> {
    let cli = cli::parse_args(args)?;
    if cli.help {
        print!("{}", cli::HELP);
        return Ok(0);
    }
    if cli.list_portals {
        cli::print_portals();
        return Ok(0);
    }
    if cli.scan_once {
        return cli::run_scan_once(&cli);
    }

    // Modo escritorio: abrimos la base una vez para la GUI (el hilo del barrido
    // abre su propia conexión sobre el mismo archivo SQLite en modo WAL).
    let db = Database::open(&cli.db)
        .map_err(|e| anyhow::anyhow!("no se pudo abrir la base {}: {e}", cli.db.display()))?;
    gui::run_gui(cli, db)?;
    Ok(0)
}
