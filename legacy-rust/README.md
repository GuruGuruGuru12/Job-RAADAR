# cl-job-radar

Aplicación de escritorio en Rust (`eframe`/`egui`) para buscar empleo en Chile:
barre 10 portales, deduplica avisos, verifica si una oferta «remota» lo es de verdad
(con cita textual literal), evalúa el match con IA vía **FreeLLMAPI** y adapta tu CV
preservando el formato original (`.docx`, `.tex` o `.md`).

- **3 pestañas:** búsqueda y filtros con barrido en vivo · ofertas con análisis IA y
  evidencia remota · gestor/adaptador de CV con diff editable lado a lado.
- **10 portales:** 7 por HTTP directo + 3 vía worker Playwright (Laborum, Bumeran, Indeed).
- **Sin cuenta ni credenciales de portales.** No postula automáticamente, no evade
  captchas. Un portal que falla queda aislado y el barrido continúa.
- **Funciona sin FreeLLMAPI ni red** con `--mock-ai --mock-scrape` (avisos y análisis de
  ejemplo locales).

Documentación de diseño y portales: [`docs/design.md`](docs/design.md),
[`docs/portals.md`](docs/portals.md), [`docs/plan.md`](docs/plan.md).

---

## 1. Requisitos

| Componente | Necesario para | Notas |
| --- | --- | --- |
| Rust estable (edición 2021) | compilar | `rustup` recomendado |
| Librerías gráficas/X11/Wayland | GUI | ver `apt-get` abajo |
| Python 3.10+ y Playwright | Laborum, Bumeran, Indeed | opcional; el resto de portales funciona sin esto |
| FreeLLMAPI en `localhost:3001` | IA real | opcional; `--mock-ai` no necesita nada |
| LibreOffice (`soffice`) | PDF de `.docx` | opcional; si falta, se guarda el `.docx` con aviso |
| `pdflatex` (TeX Live) | PDF de `.tex` | opcional; si falta, se guarda el `.tex` con aviso |

## 2. Compilar y ejecutar en Linux (Debian/Ubuntu)

```bash
# 1) Dependencias del sistema (compilación de eframe/glow/winit y diálogos)
sudo apt-get update
sudo apt-get install -y build-essential pkg-config \
  libxkbcommon-dev libx11-dev libxi-dev libgl1-mesa-dev \
  libwayland-dev libxcursor-dev libxrandr-dev libxinerama-dev

# 2) Compilar en release
cargo build --release

# 3) Abrir la interfaz gráfica
./target/release/cl-job-radar
```

La base SQLite se crea en `./jobs.db` (o en la ruta que pases con `--db`). Los CV
adaptados se guardan por defecto en `./cvs_adaptados/`.

### 2.1 Worker Playwright (solo para Laborum, Bumeran e Indeed)

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r worker/requirements.txt
python -m playwright install chromium
# Si faltan librerías del navegador en el sistema:
# python -m playwright install-deps chromium

# El worker se busca automáticamente en ./worker/pw_worker.py (también junto al
# ejecutable o en la raíz del repo). Si lanzas la app fuera del repo o sin el venv
# activado, indica el intérprete:
export CLJR_PYTHON="$PWD/.venv/bin/python"
./target/release/cl-job-radar
```

Variables del worker:

| Variable | Uso |
| --- | --- |
| `CLJR_PYTHON` | intérprete Python a usar (default `python3`, en Windows `python`/`py`) |
| `CLJR_WORKER_SCRIPT` | ruta explícita a `worker/pw_worker.py` |
| `CLJR_BROWSER_CHANNEL` | canal de Chromium: `chromium`, `chrome`, `msedge` (en Windows `msedge` por defecto; en Linux, Chromium de Playwright) |
| `CLJR_WORKER_HEADLESS` | `1` = solo headless; `0` = solo headed (con ventana) |
| `CLJR_WORKER_WAIT_MS` | espera tras cargar la página (default `9000` ms) |

El worker intenta primero **headless** y, si detecta un challenge anti-bot, reintenta
**headed** (abre una ventana real de navegador). En un servidor sin escritorio usa
`CLJR_WORKER_HEADLESS=1`.

### 2.2 Windows (probado en desarrollo)

```powershell
cargo build --release
$env:CLJR_PYTHON = "C:\ruta\a\Python\python.exe"   # si "python" del PATH no tiene Playwright
.\target\release\cl-job-radar.exe
```

El worker usa el canal `msedge` (Microsoft Edge ya instalado) si `CLJR_BROWSER_CHANNEL`
no está definido.

## 3. FreeLLMAPI

La app habla con cualquier endpoint compatible con OpenAI (`POST /chat/completions`):

```bash
export LLM_BASE_URL="http://localhost:3001/v1"   # por defecto
export LLM_API_KEY="tu-clave-si-aplica"          # opcional; se envía como Bearer
export LLM_MODEL="auto"                          # por defecto
./target/release/cl-job-radar
```

También se puede pasar por CLI: `--base-url http://localhost:3001/v1 --model auto`.

- La evaluación pide un JSON estricto por oferta: modalidad verificada
  (`real_remote` | `fake_remote` | `hybrid` | `onsite` | `unclear`), `remote_evidence`
  (fragmento **literal** del aviso), resumen, pros, gaps, score 0-100 y mensaje borrador.
- El parser tolera cercas Markdown, texto alrededor del JSON, BOM y comas finales; los
  reintentos usan backoff exponencial (`3` reintentos, base `600` ms, timeout `90` s).
- Se guarda el modelo realmente usado en `jobs.llm_model_used`.
- Si FreeLLMAPI está caído o responde basura, **el barrido no se detiene**: la oferta
  queda `eval_status='pending_eval'` con la modalidad heurística como red de seguridad y
  se puede reintentar después con «Reevaluar pendientes» (GUI) o `--eval-only` (CLI).
- **`--mock-ai`** reemplaza toda llamada IA por lógica local determinista (evaluación,
  score, modalidad y adaptación de CV, con `llm_model_used = "mock-ai"`). Útil para
  probar sin cuota ni servidor.

## 4. Uso

### 4.1 Interfaz gráfica

```bash
./target/release/cl-job-radar                 # base ./jobs.db
./target/release/cl-job-radar --db otra.db --mock-ai
```

1. **Búsqueda y filtros:** palabras clave (una por línea o separadas por coma), términos
   de inclusión/exclusión, blacklist de empresas, sueldo mínimo opcional (CLP/mes; si el
   aviso no informa sueldo no se descarta), ubicación, modalidad estricta
   (`Solo remoto real`, `Híbrido`, `Presencial`, `Todas`), checkboxes por portal y
   «Ejecutar barrido» con barra de progreso y log en vivo. Los filtros se guardan en la
   base (`settings.filters`). Si hay ofertas pendientes aparece «Reevaluar pendientes».
2. **Ofertas y análisis:** tabla ordenable por score, fecha, portal, modalidad, título,
   empresa o estado; insignia de modalidad verificada; panel lateral con resumen IA,
   fortalezas, brechas, evidencia textual remota, enlace al aviso, descripción completa y
   cambio de estado (`new`, `saved`, `applied`, `ignored`). La lista respeta el toggle de
   modalidad de la pestaña 1.
3. **Gestor y adaptador de CV:** «Cargar CV base…» (`.docx`, `.tex`, `.md`), elige una
   oferta y pulsa «Adaptar CV a esta oferta». Verás original (izquierda) y versión
   adaptada **editable** (derecha), el diff línea a línea y las notas de la IA.
   «Guardar CV adaptado» escribe `CV_<Empresa>_<AAAAMMDD>.<ext>` en la carpeta elegida:
   - `.docx`: solo se reescribe el texto de los párrafos modificados (se conserva el
     formato: estilos, fuentes, márgenes, tablas); PDF opcional si `soffice` está en PATH.
   - `.tex`: preámbulo original intacto + cuerpo propuesto; compila a PDF con `pdflatex`
     si está instalado.
   - `.md`: se guarda tal cual (sin PDF automático).

### 4.2 Línea de comandos (`--scan-once`)

```bash
# Ayuda y catálogo de portales
./target/release/cl-job-radar --help
./target/release/cl-job-radar --list-portals

# Barrido headless real (sin GUI), evaluación simulada local
./target/release/cl-job-radar --mock-ai --scan-once \
  --keywords "programador,desarrollador backend" --max 8 --db jobs.db

# Prueba completa sin red ni IA (avisos de ejemplo + análisis mock)
./target/release/cl-job-radar --mock-ai --mock-scrape --scan-once --db research/demo.db

# Solo algunos portales
./target/release/cl-job-radar --mock-ai --scan-once --portals bne,getonbrd,linkedin \
  --keywords "rust" --max 5

# Reintentar la IA solo con las ofertas pendientes (sin volver a scrapear)
./target/release/cl-job-radar --scan-once --eval-only --db jobs.db
```

| Flag | Descripción |
| --- | --- |
| `--mock-ai` | no llama a FreeLLMAPI; evaluación y CV simulados localmente |
| `--mock-scrape` | usa 8 avisos de ejemplo locales en lugar de consultar portales |
| `--scan-once` | barrido headless, imprime resumen y termina (código 0 si no hay error fatal) |
| `--eval-only` | con `--scan-once`: solo reevalúa ofertas en `pending_eval` |
| `--list-portals` | lista los 10 portales con id, grupo y si usan navegador |
| `--db <ruta>` | base SQLite (default `jobs.db`) |
| `--base-url <url>` | URL base de FreeLLMAPI (default `$LLM_BASE_URL` o `http://localhost:3001/v1`) |
| `--model <modelo>` | modelo a solicitar (default `$LLM_MODEL` o `auto`) |
| `--portals a,b` | con `--scan-once`: portales a consultar (default todos) |
| `--keywords a,b` | con `--scan-once`: palabras clave (default `programador`) |
| `--max <n>` | con `--scan-once`: tope de avisos por portal y keyword (default 12) |

El código de salida de `--scan-once` es `0` aunque fallen portales o la IA (los errores
se listan en el resumen); es `1` solo ante un error fatal (base inaccesible, argumento
inválido). Los errores por portal o por oferta quedan en el resumen y en el log.

## 5. Portales

| ID | Portal | Grupo | Método |
| --- | --- | --- | --- |
| `computrabajo` | Computrabajo Chile | 1 | HTTP + HTML |
| `chiletrabajos` | Chiletrabajos | 1 | HTTP + HTML |
| `laborum` | Laborum | 1 | Playwright (API interna `searchV2`) |
| `bumeran` | Bumeran | 1 | Playwright (misma API que Laborum) |
| `trabajando` | Trabajando.cl | 1 | HTTP + API JSON |
| `getonbrd` | Get on Board | 2 | HTTP + HTML |
| `bne` | Bolsa Nacional de Empleo | 2 | HTTP + API JSON |
| `empleospublicos` | Empleos Públicos | 2 | HTTP + API JSON + detalle HTML |
| `indeed` | Indeed Chile | 2 | Playwright (tarjetas + panel de detalle) |
| `linkedin` | LinkedIn Jobs Chile | 2 | HTTP + guest API |

Detalles de endpoints, selectores y limitaciones por portal en
[`docs/portals.md`](docs/portals.md).

Notas prácticas:

- **Empleos Públicos** filtra en cliente por Cargo/Área; palabras como «programador»
  pueden devolver 0 avisos porque el sector público usa otros nombres de cargo (prueba
  «analista»).
- **Laborum y Bumeran** comparten avisos: el deduplicado los fusiona y registra el otro
  portal en `also_seen_on`.
- **LinkedIn** usa la API pública de invitados; puede limitar tasa o devolver menos
  resultados sin sesión.
- Los portales cambian su HTML/API con el tiempo; si uno falla, revisa el log: el resto
  sigue funcionando.

## 6. Modelo de datos y verificación de remoto

SQLite (`jobs.db`, WAL) con tablas `jobs`, `cv_profiles`, `tailored_cvs` y `settings`.

- **Estados de usuario:** `new` | `saved` | `applied` | `ignored`.
- **Evaluación:** `eval_status` = `pending_eval` | `evaluated` (+ `eval_error`);
  `verified_modality` = `real_remote` | `fake_remote` | `hybrid` | `onsite` | `unclear`.
- **Deduplicado:** hash SHA-256 de `título|empresa|ciudad` normalizados + similitud
  (Jaro-Winkler ≥ 0.90 o Jaccard de tokens ≥ 0.75 con misma empresa/ciudad). Al fusionar
  se conserva la descripción más rica, se agrega el portal a `also_seen_on` y se conserva
  el mejor score.
- **Remoto real:** `real_remote` y `fake_remote` exigen `remote_evidence` literal
  (subcadena normalizada del aviso). Si la IA cita algo que no está en el texto, se
  descarta y decide la heurística local (frases positivas/negativas + requisitos de
  residencia/zona horaria). `fake_remote` = el portal lo etiqueta remoto pero el cuerpo
  exige presencialidad, oficina o híbrido.
- **Score 0-100:** score IA + bono por keywords en el título + afinidad con la
  descripción − penalizaciones por exclusiones, acotado a `[0, 100]`.

## 7. Tests y compilación

```bash
cargo test --workspace           # core + scrapers + app
cargo build --release            # binario en target/release/cl-job-radar
```

- `crates/core`: modelos, SQLite, dedupe, cliente LLM con parser tolerante y mock,
  verificación de remoto, scoring y adaptador de CV (`.docx` real generado en test).
- `crates/scrapers`: trait `JobScraper`, registro de portales y tests de parseo con
  fixtures HTML/JSON reales en `research/html/`.
- `crates/app`: parser de CLI y orquestador (barrido mock sin duplicados, fallo de IA que
  deja `pending_eval` y reevaluación posterior).

## 8. Estructura del repositorio

```
crates/core        cl-job-radar-core      modelos, SQLite, dedupe, LLM, remoto, scoring, CV
crates/scrapers    cl-job-radar-scrapers  trait JobScraper + 10 portales + puente Playwright
crates/app         cl-job-radar           binario: GUI egui + orquestador + CLI
worker/            pw_worker.py           worker Playwright (Laborum, Bumeran, Indeed)
docs/              design.md, plan.md, portals.md
research/          fixtures HTML/JSON reales usados por los tests y sondas de desarrollo
jobs.db            base SQLite creada al ejecutar (ignorada por git)
```

## 9. Límites conocidos

- FreeLLMAPI no estaba corriendo durante el desarrollo, así que no se probó contra ese
  servicio concreto. La ruta HTTP real del cliente (request con Bearer, respuesta
  compatible con OpenAI, JSON en cercas, reintento ante JSON inválido y modelo usado) sí
  está cubierta por un test con servidor local; con el servicio caído las ofertas quedan
  `pending_eval` y el barrido termina igual (probado en vivo).
- Laborum, Bumeran e Indeed dependen de Playwright y de que su anti-bot no cambie; pueden
  requerir modo headed (`CLJR_WORKER_HEADLESS=0`) o fallar temporalmente.
- Sin LibreOffice no hay PDF para `.docx` (se avisa y se guarda el `.docx`).
- La app no reemplaza la revisión humana: verifica siempre el aviso original y tu CV
  antes de postular. La IA tiene prohibido inventar experiencia, empresas o fechas.
