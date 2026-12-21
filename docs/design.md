# cl-job-radar — Documento de diseño

Fecha: 2026-12-20
Estado: aprobado por el encargo de la sección 7 (entrega en 4 pasos)

## 1. Intención

Aplicación de escritorio para buscar empleo en Chile: barre portales chilenos, deduplica,
verifica si una oferta "remota" lo es de verdad (con evidencia textual), evalúa el match
con IA vía FreeLLMAPI y adapta el CV del usuario sin alterar su formato visual.

## 2. Objetivos / no objetivos

- Objetivo: GUI simple en egui con 3 pestañas, motor de scraping con fallo aislado por
  portal, verificación de remoto real, evaluación IA con JSON validado, modo `--mock-ai`,
  adaptación de CV `.docx` / `.tex` / `.md` preservando formato, diff lado a lado antes de
  guardar.
- No objetivo: postular automáticamente, almacenar credenciales de portales, evadir
  captchas o paywalls, garantizar que todos los portales respondan siempre (se documenta
  el estado anti-bot de cada uno).

## 3. Hallazgos de la inspección real (2026-12-20)

Ver `docs/portals.md` para selectores, URLs y evidencia. Resumen:

| Portal | Acceso verificado | Estrategia |
| --- | --- | --- |
| Computrabajo Chile | HTML server-side (200) | HTTP + `scraper` |
| Chiletrabajos | HTML server-side (200) | HTTP + `scraper` |
| Trabajando.cl | API JSON pública (`/api/searchjob`, `/api/ofertas/{id}`) | HTTP + `serde_json` |
| Get on Board | HTML server-side (`/empleos-{q}`, detalle `#job-body`) | HTTP + `scraper` |
| BNE | API JSON (`POST /api/ofertas/busqueda`), descripción incluida | HTTP + `serde_json` |
| Empleos Públicos | API JSON (`/apiConvocatorias.ashx`) + detalle ASP.NET | HTTP + `scraper` |
| LinkedIn Jobs | guest API (`seeMoreJobPostings/search`, `jobPosting/{id}`) | HTTP + `scraper` |
| Laborum | Cloudflare: `reqwest` recibe shell JS; con Playwright carga y, dentro de la página, su API `searchV2` responde con `x-site-id: BMCL` + `x-session-jwt` (de `localStorage`) | Worker Playwright |
| Bumeran | Redirige a laborum.cl (misma red y mismas ofertas) | Worker Playwright (alias de la API de Laborum) |
| Indeed Chile | `reqwest` recibe 403; con Playwright renderiza. El detalle solo carga al hacer clic en la tarjeta (`vjk=<jk>`), no yendo directo a `/viewjob` | Worker Playwright |

Estado en vivo (2026-12-20): los 10 portales respondieron con `--mock-ai --scan-once`
(los 7 HTTP en ~6 s y los 3 Playwright en ~16 s). Empleos Públicos filtró 0 con
«programador» y devolvió avisos con «analista» (su base no usa el cargo «programador»).
Detalle de endpoints, selectores y hallazgos en `docs/portals.md`.

Entorno: FreeLLMAPI no estaba corriendo en `localhost:3001` durante el desarrollo → el
modo `--mock-ai` es la vía para probar todo sin cuota. No hay LibreOffice instalado →
`.docx → PDF` es opcional y se omite con aviso; `pdflatex` sí está y compila `.tex`.

## 4. Arquitectura

Workspace Cargo con tres crates y un worker Python:

```
crates/core       cl-job-radar-core      modelos, SQLite, dedupe, LLM, verificador remoto, scoring, CV
crates/scrapers   cl-job-radar-scrapers  trait JobScraper + 10 conectores + puente Playwright
crates/app        cl-job-radar           binario: GUI egui/eframe + orquestador de barrido + CLI
worker/pw_worker.py                      fallback Playwright (Laborum, Bumeran, Indeed)
```

- **Concurrencia:** `reqwest::blocking` + hilos (`std::thread::scope`) por portal. La GUI
  nunca bloquea: lanza el barrido en un hilo y recibe eventos por `mpsc` + `request_repaint`.
- **Trait `JobScraper`:** `id()`, `display_name()`, `group()`, `needs_browser()`,
  `search(&SearchQuery) -> Result<Vec<ScrapedJob>, ScraperError>`. El orquestador ejecuta
  cada portal en su propio hilo y captura el error; un portal caído no detiene el resto.
- **Contrato de datos:** `ScrapedJob` (source, external_id, url, title, company, location,
  portal_modality, salary_raw, description, published_at). La modalidad del portal se
  conserva cruda (`portal_modality`) y se normaliza para filtros.
- **Worker Playwright:** `python worker/pw_worker.py --portal <id> --query <q> --max N`
  imprime una línea JSON `{portal, jobs:[ScrapedJob...], error}` por stdout. Rust lo
  invoca con `CLJR_PYTHON` (default `python3` en Unix, `python`/`py` en Windows). El
  worker usa Edge (`msedge`) en Windows y Chromium de Playwright en Linux; intenta
  headless y reintenta headed si detecta challenge. Variables: `CLJR_PYTHON`,
  `CLJR_WORKER_SCRIPT`, `CLJR_BROWSER_CHANNEL`, `CLJR_WORKER_HEADLESS`,
  `CLJR_WORKER_WAIT_MS`.
- **Orquestador (`crates/app/src/orchestrator.rs`):** fases (1) scraping en paralelo con
  `std::thread::scope` y canal `mpsc` (cada portal aislado) e ingesta secuencial con
  prefiltro + `insert_or_merge`, y (2) evaluación de todas las ofertas `pending_eval`.
  Emite `ScanEvent::{Log, Stage, Progress, JobsChanged, Finished(ScanSummary)}`; un
  fallo de IA deja la oferta pendiente y suma a `eval_failed` sin cortar el lote.

## 5. Núcleo

### 5.1 SQLite (`jobs.db`)

Tablas del enunciado (`jobs`, `cv_profiles`, `tailored_cvs`) más `settings` (clave/valor:
filtros de la GUI, etc.) y columnas de apoyo en `jobs`: `dedupe_hash`, `title_norm`,
`company_norm`, `city_norm`, `remote_notes` (alcance: residencia/zona horaria),
`eval_status` (`pending_eval` | `evaluated`), `eval_error`, `also_seen_on` (JSON de otros
portales), `verified_modality` y `remote_evidence`. `status` de usuario: `new` | `saved` |
`applied` | `ignored`. La base abre en WAL con `busy_timeout` de 5 s para convivir con el
hilo del barrido. Código autoritativo: `crates/core/src/db.rs`.

### 5.2 Deduplicación

- Hash exacto de `título|empresa|ciudad` normalizados (minúsculas, sin tildes ni
  puntuación, sufijos legales como S.A./SpA/Ltda fuera).
- Similitud: misma empresa normalizada y (`Jaro-Winkler(título) ≥ 0.90` o Jaccard de
  tokens ≥ 0.75) y misma ciudad (o una ausente, o ambas remotas).
- Al fusionar: se conserva el registro más completo (descripción más larga / con más
  campos), se agrega el otro portal a `also_seen_on`, se conserva el mejor `match_score`.

### 5.3 FreeLLMAPI

- `LLM_BASE_URL` (default `http://localhost:3001/v1`), `LLM_API_KEY`, `LLM_MODEL=auto`.
- `POST /chat/completions`, `Authorization: Bearer`, `messages` system+user. Se registra
  `llm_model_used` desde la respuesta (`model`) o el modelo configurado.
- Parser tolerante: quita BOM, bloquea cercas ```` ```json ````, extrae el primer objeto
  JSON balanceado respetando strings/escapes, valida con `serde` en structs estrictos.
- Reintentos con backoff exponencial (hasta 3 reintentos tras el intento inicial: 600 ms,
  1800 ms, 5400 ms; timeout 90 s por request) ante error de red, HTTP no-2xx o JSON
  inválido. Si el lote falla, el aviso queda `eval_status='pending_eval'` con la
  modalidad heurística y el barrido continúa; se reintenta con «Reevaluar pendientes» o
  `--eval-only`.
- `--mock-ai`: evaluador y adaptador deterministas locales; `llm_model_used = "mock-ai"`.

### 5.4 Verificación de remoto real

- Heurísticas deterministas (siempre disponibles, también como red de seguridad):
  frases positivas ("100% remoto", "teletrabajo", "home office", "remoto desde"), frases
  negativas ("100% presencial", "asistir a oficina", "días en oficina", "híbrido",
  "presencial"), y extracción de requisitos de residencia/zona horaria ("residir en
  Chile", "LATAM", "UTC-3", "GMT-4", etc.).
- La IA clasifica: `real_remote` | `fake_remote` | `hybrid` | `onsite` | `unclear` y
  devuelve `remote_evidence` (fragmento literal). Se valida que la evidencia sea
  subcadena del texto (normalizada); si no, se sustituye por la evidencia heurística.
- `fake_remote` = portal etiqueta remoto/teletrabajo/home office y el cuerpo exige
  presencialidad, oficina o híbrido. Si la IA falla, decide la heurística.

### 5.5 Filtros y score

- Filtros duros de barrido: blacklist de empresas, exclusiones (título+descripción),
  ubicación/comuna (si se indica), sueldo mínimo (si se indica; sin sueldo parseable no se
  descarta, se marca). Parseo de sueldo CLP: `$ 1.800.000,00 (Mensual)`, rangos
  `1.200.000 - 1.500.000`, `$1.2M`; se mensualiza ("anual" / 12).
- Toggle de modalidad (estricto, aplicado a la lista de ofertas): `Solo remoto real` →
  `real_remote`; `Híbrido` → `hybrid`; `Presencial` → `onsite`; `Todas` → todo.
- `match_score` 0-100: score IA + bono determinista por keywords del usuario presentes en
  el título y en la descripción, menos penalizaciones por términos excluidos, acotado a
  `[0, 100]` (`core::scoring::adjust_match_score`). En modo mock, un `fake_remote` bajo
  el filtro `RemoteOnly` recibe −45.

## 6. Adaptador de CV

- Carga `.docx` (extrae párrafos con índice real), `.tex` (separa preámbulo/cuerpo) o
  `.md`. El preámbulo LaTeX nunca se toca.
- La IA devuelve solo ediciones de texto existente: para `.docx`,
  `{"changes":[{"paragraph_index":N,"new_text":"..."}]}`; para `.tex`,
  `{"body":"..."}`; para `.md`, `{"content":"..."}`. Instrucción explícita: no inventar
  experiencia, no agregar empresas/títulos/fechas, no tocar diseño.
- `.docx`: se reescribe solo el texto de los `<w:t>` del párrafo objetivo (el primer run
  conserva su `rPr`; los demás `<w:t>` del párrafo quedan vacíos). Todo el resto del XML
  (estilos, fuentes, márgenes, tablas, colores) y los demás archivos del zip se copian
  byte a byte. El índice de párrafo se cuenta igual en extracción y reescritura.
- `.tex`: se escribe preámbulo original + cuerpo propuesto; si `pdflatex` está, compila en
  directorio temporal y copia el PDF junto al `.tex`.
- `.docx → PDF`: solo si `soffice`/`libreoffice` está en PATH; si no, aviso.
- `--mock-ai`: propuesta determinista local (un párrafo de perfil en `.docx`, un párrafo
  `\noindent` al final del cuerpo en `.tex`, una sección al final en `.md`).
- Diff lado a lado en la GUI: original (izquierda) vs propuesto editable (derecha). En
  `.docx` se edita párrafo a párrafo (solo los no vacíos, con su índice real); en `.tex`
  y `.md` se edita el cuerpo/texto completo. Al guardar («Guardar CV adaptado») se
  sincronizan las ediciones, se escribe `CV_<Empresa>_<YYYYMMDD>.<ext>` en la carpeta de
  salida y se registra en `tailored_cvs` (incluye el diff JSON y la ruta). El PDF es
  automático si `soffice` (docx) o `pdflatex` (tex) están disponibles; `.md` no genera PDF.

## 7. GUI (egui/eframe)

- Pestaña 1 — Búsqueda y filtros: keywords, inclusiones/exclusiones, blacklist de
  empresas, sueldo mínimo, ubicación, radio de modalidad, checkboxes por portal, botón
  "Ejecutar barrido", barra de progreso y log en vivo.
  Incluye toggle de modalidad estricta (`Solo remoto real`, `Híbrido`, `Presencial`,
  `Todas`), que filtra la lista de la pestaña 2, y «Reevaluar pendientes».
- Pestaña 2 — Ofertas y análisis: tabla ordenable por score, fecha, portal, modalidad,
  título, empresa y estado; insignias de modalidad y estado; panel lateral con resumen
  IA, fortalezas, brechas, evidencia textual remota, notas de alcance, mensaje borrador,
  enlace al aviso, descripción completa y selector de estado (`new`/`saved`/`applied`/
  `ignored`).
- Pestaña 3 — Gestor y adaptador de CV: cargar CV base con `rfd` (`.docx`/`.tex`/`.md`),
  perfiles guardados en `cv_profiles`, elegir oferta, «Adaptar CV a esta oferta» (en hilo
  aparte, sin bloquear la GUI), diff lado a lado editable, notas de la IA, «Guardar CV
  adaptado» en la carpeta configurable e historial de CV adaptados (`tailored_cvs`).

## 8. Riesgos y límites conocidos

- Portales con anti-bot (Laborum, Bumeran, Indeed) pueden cambiar o bloquear; fallan
  aislados y se registra el motivo. Playwright headed abre una ventana real.
- La evaluación de remoto depende de la descripción disponible; si un portal no entrega
  descripción completa, se clasifica `unclear` salvo señal fuerte.
- Sin FreeLLMAPI activo, usar `--mock-ai`. Sin LibreOffice no hay PDF para `.docx`.
- FreeLLMAPI no estaba corriendo durante el desarrollo: el cliente HTTP real se valida
  con un test que levanta un servidor local compatible con OpenAI (Bearer, modelo,
  reintento ante JSON inválido) y el fallback `pending_eval` se probó en vivo con el
  servicio caído; contra el FreeLLMAPI real no se hizo una corrida completa.
- El worker Playwright abre una ventana de navegador real en modo headed; en un entorno
  sin escritorio usar `CLJR_WORKER_HEADLESS=1` y aceptar que algunos portales pueden
  bloquear ese modo.
