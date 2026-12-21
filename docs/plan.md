# Plan de ejecución — cl-job-radar

Entregables de la sección 7 del encargo. Cada fase se verifica con un comando nombrado.

## Fases

### Fase 0: Estructura, contrato y documentación de portales (XS)
- Workspace Cargo (core, scrapers, app) + `worker/` + docs (`design.md`, `portals.md`).
- Verificación: `cargo metadata --no-deps --format-version 1` lista los 3 paquetes.

### Fase 1: Núcleo (M)
- `models`, `normalize`, `db`, `dedupe`, `llm` (cliente + parser tolerante + mock),
  `remote` (heurística + verificación), `scoring`. Tests unitarios.
- Verificación: `cargo test -p cl-job-radar-core`.

### Fase 2: Adaptador de CV (M)
- `cv/docx.rs` (zip + quick-xml, preservación de runs), `cv/latex.rs`, `cv/markdown.rs`,
  diff y pipeline de adaptación. Tests con `.docx` generado en el test.
- Verificación: `cargo test -p cl-job-radar-core cv::`.

### Fase 3: Scrapers (M/L)
- Trait `JobScraper`, 7 conectores HTTP (Computrabajo, Chiletrabajos, Trabajando,
  Get on Board, BNE, Empleos Públicos, LinkedIn) + 2 conectores Playwright (Laborum/
  Bumeran, Indeed) + registro. Fixtures reales para tests de parseo.
- Verificación: `cargo test -p cl-job-radar-scrapers`.

### Fase 4: Worker Playwright (S)
- `worker/pw_worker.py` (Laborum/Bumeran/Indeed), `requirements.txt`.
- Verificación: ejecución real con `--mock-ai` y resultado JSON por portal.

### Fase 5: App GUI + orquestador + CLI (L)
- `cl-job-radar`: flags `--mock-ai`, `--mock-scrape`, `--db`, `--base-url`, `--model`,
  `--scan-once`, `--list-portals` (más `--portals`, `--keywords`, `--max`, `--eval-only`
  para modo headless). Tres pestañas, barrido en hilo con eventos, CV con diff editable y
  exportación que preserva formato.
- Verificación: `cargo build -p cl-job-radar` + `cargo run -p cl-job-radar -- --mock-ai
  --mock-scrape --scan-once` y arranque de GUI.

### Fase 6: README y verificación final (S)
- README en español con comandos exactos para Linux (deps, compilación, FreeLLMAPI,
  Playwright, ejecución).
- Verificación: `cargo test --workspace` y `cargo build --workspace --release` (debug al
  menos; release si el tiempo lo permite).

## Decisiones

| Decisión | Opción elegida | Motivo |
| --- | --- | --- |
| HTTP | `reqwest::blocking` + hilos | Menos complejidad que tokio; la GUI ya usa hilos |
| SQLite | `rusqlite` con `bundled` | Portable Linux/Windows sin SQLite del sistema |
| Laborum/Bumeran/Indeed | Worker Playwright | `reqwest` recibe shell/403; navegador real sí carga |
| HTML | `scraper` 0.22 | Selectores CSS sobre fixtures reales |
| DOCX | `zip` + `quick-xml` | Reescribe solo texto de `<w:t>`; preserva todo lo demás |
| Versiones | eframe/egui 0.31, rfd 0.15 | API estable conocida, compila en Rust 1.100 |

## Siempre / Nunca

- Siempre: un portal que falla no detiene el barrido; evidencias literales guardadas;
  parser JSON tolerante; nada de inventar experiencia en el CV.
- Nunca: automatizar postulaciones, evadir captchas, guardar contraseñas de portales.

## Progreso

| Fase | Estado | Verificación |
| --- | --- | --- |
| 0 Estructura | completada | 3 crates + worker + `docs/{design,portals,plan}.md` + `README.md` |
| 1 Núcleo | completada | `cargo test -p cl-job-radar-core --lib` → 50 tests OK |
| 2 CV | completada | incluida en los 50 tests de core (docx real, tex, md) |
| 3 Scrapers | completada | `cargo test -p cl-job-radar-scrapers --lib` → 21 tests OK |
| 4 Worker | completada | probado en vivo: Laborum, Bumeran e Indeed vía `--scan-once` |
| 5 App | completada | `cargo test -p cl-job-radar` → 5 tests OK; GUI abre; barrido real de 10 portales OK |
| 6 README | completada | `README.md` con comandos Linux; falta `cargo build --release` final |

Pendiente/limitación: FreeLLMAPI no corría en `localhost:3001` durante el desarrollo; la
ruta HTTP del cliente se cubre con un test de servidor local y el modo real contra el
servicio no se ejecutó. LibreOffice no está instalado (PDF de `.docx` omitido con aviso).
