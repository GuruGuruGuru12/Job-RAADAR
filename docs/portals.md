# Portales — acceso real, selectores y límites

Inspección y pruebas en vivo: **2026-12-20** (Windows, Edge `msedge` para Playwright, Python 3.14).
Cada portal implementa el trait `JobScraper` y falla de forma aislada: si uno se cae o
cambia su HTML, el barrido sigue y el error queda en el log y en `ScanSummary.errors`.

## Resumen

| ID | Portal | Grupo | Navegador | Vía de acceso | Última prueba en vivo |
| --- | --- | --- | --- | --- | --- |
| `computrabajo` | Computrabajo Chile | 1 | no | HTML server-side | 3 avisos, 1,4 s |
| `chiletrabajos` | Chiletrabajos | 1 | no | HTML server-side | 3 avisos, 1,4 s |
| `laborum` | Laborum | 1 | sí | Playwright + API interna | 2 avisos, 15,8 s |
| `bumeran` | Bumeran | 1 | sí | Playwright + API de Laborum | 2 avisos, 13,9 s |
| `trabajando` | Trabajando.cl | 1 | no | API JSON pública | 3 avisos, 1,2 s |
| `getonbrd` | Get on Board | 2 | no | HTML server-side | 3 avisos, 5,6 s |
| `bne` | Bolsa Nacional de Empleo | 2 | no | API JSON pública | 3 avisos, 1,4 s |
| `empleospublicos` | Empleos Públicos | 2 | no | API JSON + detalle HTML | 2 avisos con «analista», 2,8 s |
| `indeed` | Indeed Chile | 2 | sí | Playwright (clic en tarjeta) | 2 avisos, 15,9 s |
| `linkedin` | LinkedIn Jobs Chile | 2 | no | Guest API pública | 3 avisos, 1,2 s |

Prueba en vivo del orquestador (`--mock-ai --scan-once --keywords programador --max 3`):
7 portales HTTP → 18 avisos en 5,8 s, 0 errores. Luego `--portals laborum,indeed,bumeran
--max 2` → 6 avisos en 15,9 s, 0 errores, con 3 fusiones por deduplicado (Bumeran y
Laborum devuelven los mismos avisos). Empleos Públicos devolvió 0 con «programador» (no
hay cargos con esa palabra en su base) y 2 con «analista».

## Convenciones transversales HTTP

- `reqwest::blocking` con UA de navegador Chrome 131, `timeout` 25 s y `connect_timeout`
  10 s; `Accept-Language: es-CL,es;q=0.9,en;q=0.6`.
- Cada keyword se consulta por separado y los resultados se deduplican por
  `external_id` dentro del portal; `max_per_portal` (default 12) limita avisos por portal
  y keyword (máximo 50 desde la GUI).
- Si la búsqueda no trae keywords, cada conector busca `"programador"`.
- Parseo HTML con `scraper` 0.22 (selectores CSS) y JSON con `serde_json`; los errores de
  red/HTTP se mapean a `ScraperError::{Http, Network, Blocked, Parse, Unavailable,
  Worker}`.
- Los conectores HTTP piden el detalle de cada aviso para obtener la descripción
  (salvo BNE, cuya API ya la incluye); un fallo en el detalle no descarta el aviso.

## Grupo 1 — búsqueda general

### Computrabajo Chile (`computrabajo`, HTTP)

- **Listado:** `GET https://cl.computrabajo.com/trabajo-de-{keyword-slug}`.
  Tarjetas `article.box_offer`; título y enlace `h2 a`; empresa
  `a[offer-grid-article-company-url]`; ubicación `p.fs16`; chips `div.fs13 span.dIB`;
  sueldo si hay `span.i_salary`; modalidad si hay `span.i_home_office`; fecha
  `p.fs13.fc_aux`.
- **Detalle:** `GET /ofertas-de-trabajo/{id}-{slug}` (enlace de la tarjeta). Contenedor
  `div[div-link='oferta']`; párrafos `p.mbB`, encabezados `p.fwB`, listas `ul.disc li`,
  etiquetas `div.mbB span.tag`, fecha `p.fc_aux`.
- **Modalidad:** etiqueta del portal (`Home office` / teletrabajo) → `portal_modality`;
  el cuerpo suele contradecirla (caso típico de `fake_remote` que detecta el verificador).
- **Límite:** HTML puede variar por región; sin JS no hay paginación infinita.

### Chiletrabajos (`chiletrabajos`, HTTP)

- **Listado:** `GET https://www.chiletrabajos.cl/encuentra-un-empleo?2={keyword}`.
  Tarjetas `div.col-sm-12.px-0[onclick]`; título `h2.title a`; metadata `h3.meta`
  (empresa, ubicación, fecha).
- **Detalle:** enlace de la tarjeta; contenedor `#detalle-oferta .job-item.detalle`,
  descripción en `div.p-x-3` (se excluyen encabezados de postulación y barras laterales).
- **Modalidad:** se deduce de la etiqueta del aviso (`portal_modality`) y del texto.
- **Límite:** los avisos con pubilicación «destacada» repiten estructura; el `onclick` de
  la tarjeta define el enlace real (se parsea con regex).

### Laborum (`laborum`, Playwright)

- `reqwest` recibe un shell JS / challenge de Cloudflare; con navegador real carga.
- **Flujo del worker** (`worker/pw_worker.py --portal laborum`):
  1. Abre `https://www.laborum.cl/empleos-busqueda-{keyword-slug}.html` y espera
     (default 9 s, `CLJR_WORKER_WAIT_MS`).
  2. Dentro de la página ejecuta `fetch('/api/avisos/searchV2?pageSize={max}&page=0&sort=RELEVANTES')`
     con cabeceras `x-site-id: BMCL` y `x-session-jwt: <localStorage.sessionJwt>`.
     **Hallazgo clave:** sin `x-site-id: BMCL` la API responde HTTP 400
     `No se incluyó el header "x-site-id"`; el JWT se obtiene de `localStorage` tras
     cargar la página.
  3. Por cada aviso pide el detalle con
     `fetch('/api/candidates/fichaAvisoNormalizada/{id}')` con las mismas cabeceras.
- **Campos mapeados:** `titulo`, `empresa` (o `confidencial`), `modalidadTrabajo`
  (etiqueta del portal, p. ej. «Híbrido»), `localizacion`, `descripcion` (texto completo),
  `seoFriendlyUrl`, sueldo si viene, fecha ISO.
- **Límite:** depende de que Laborum mantenga la API interna y de que Cloudflare no pida
  interacción; el worker reintenta en modo headed si headless falla.

### Bumeran (`bumeran`, Playwright)

- Bumeran Chile redirige a `laborum.cl` (misma red y mismas ofertas). El portal usa el
  mismo worker con `--portal bumeran`: abre Laborum y consulta la misma API `searchV2` +
  `fichaAvisoNormalizada` descrita arriba.
- Los avisos que también salen en Laborum se **fusionan** por deduplicado (título,
  empresa y ciudad equivalentes) y el portal alternativo queda en `also_seen_on`.
- **Límite:** al compartir fuente con Laborum, un bloqueo de Laborum afecta a ambos.

### Trabajando.cl (`trabajando`, HTTP)

- **Listado:** `GET https://www.trabajando.cl/api/searchjob?palabraClave={keyword}&pagina=1&orden=RANKING&tipoOrden=DESC`
  (JSON; campos de oferta, empresa, ubicación, fecha y modalidad si existe).
- **Detalle:** `GET https://www.trabajando.cl/api/ofertas/{idOferta}` (JSON con la
  descripción y requisitos).
- **Límite:** API sin documentar sujeta a cambios; se envía `Referer` y `Origin` del
  sitio.

## Grupo 2 — técnico / público / internacional

### Get on Board (`getonbrd`, HTTP)

- **Listado:** `GET https://www.getonbrd.com/empleos-{keyword-slug}`. Tarjetas
  `ul.gb-results-list > a.results-item`; título `h4.results-list-title strong`; empresa
  `.size0 strong`; ubicación `span.location`; modalidad `span.tooltipster`
  («Remoto», «Híbrido», etc.); fecha `.results-secondary .opacity-half.size0`.
- **Detalle:** `GET {url de la tarjeta}`; descripción `#job-body`, tecnologías
  `strong.size1`, fecha `time`, título `h1`.
- **Límite:** el sitio es una SPA pero entrega HTML server-side con los datos; el detalle
  es la fuente principal de la descripción.

### Bolsa Nacional de Empleo (`bne`, HTTP)

- **Listado y descripción:** `POST https://bne.gob.cl/api/ofertas/busqueda?page={n}&size=20`
  con `Content-Type: application/json` y cuerpo `{"textoBusqueda": "<keyword>"}`.
  La respuesta incluye la descripción completa del aviso (no requiere detalle).
- **Campos mapeados:** título del cargo, empresa/institución, región/comuna, fecha de
  publicación, tipo de jornada, renta si existe, modalidad si existe.
- **Límite:** API pública sin autenticación; paginación por `page`/`size`.

### Empleos Públicos (`empleospublicos`, HTTP)

- **Listado:** `GET https://www.empleospublicos.cl/apiConvocatorias.ashx?page={n}&pageSize=120`
  (hasta 5 páginas = 600 convocatorias). Campos JSON: `Cargo`,
  `Institución / Entidad`, `Área de Trabajo`, `Región`, `Ciudad`, `Tipo de Vacante`,
  `Renta Bruta`, `Fecha Inicio`, `Fecha Cierre Convocatoria`, `url`, `Ministerio`.
  La renta chilena (`2037452,00`) se formatea como `$2.037.452 (Renta Bruta)`.
- **Filtro:** la API ignora búsquedas de varias palabras («analista programador» → 0),
  así que se pagina sin filtro y se filtra en cliente por `Cargo` + `Área de Trabajo`
  con match de keyword (tokens, sin tildes). Por eso «programador» puede dar 0 avisos.
- **Detalle:** `GET {url}` (ASP.NET, `?i={id}`); se extraen módulos
  `section.detail-template__module` (Descripción del Cargo, Funciones, Perfil,
  Requisitos Generales) excluyendo calendarización y pie de página. Se añaden notas de
  tipo de vacante, cierre y área.
- **Límite:** poco volumen para TI; útil para cargos públicos («analista», «administrativo»).

### Indeed Chile (`indeed`, Playwright)

- `reqwest` recibe HTTP 403; con navegador real renderiza.
- **Flujo del worker** (`worker/pw_worker.py --portal indeed`):
  1. Abre `https://cl.indeed.com/jobs?q={keyword}&l=Chile` y espera el render.
  2. Lee las tarjetas `div.job_seen_beacon`: `jk` desde `a[data-jk]`, título
     `h3.jobTitle span` (o `h3.jobTitle`), empresa
     `[data-testid='company-name']`, ubicación `[data-testid='text-location']`, fecha
     `span.date` o `[data-testid='myJobsStateDate']`.
  3. **Detalle:** hace **clic** en `a[data-jk="{jk}"]` dentro de los resultados y espera
     a que la URL contenga `vjk={jk}`. El panel derecho
     (`#jobsearch-ViewjobPaneWrapper [data-testid='viewjob-job-content']`) entrega la
     descripción; la empresa se afina con `[data-testid='company-info-metadata']`.
     **Hallazgo clave:** navegar directo a `/viewjob?jk=...` redirige a login/verificación
     anti-bot; el clic en la tarjeta sí carga el detalle.
  4. La URL pública que se guarda es `https://cl.indeed.com/viewjob?jk={jk}`.
- **Límite:** Indeed es el portal más frágil (ofuscación, cambios de `data-testid`,
  ventanas de verificación). Si una tarjeta no abre el panel, se conserva la tarjeta sin
  descripción completa.

### LinkedIn Jobs Chile (`linkedin`, HTTP)

- **Listado (guest API):**
  `GET https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords={keyword}&location=Chile&start=0`.
  Tarjetas `div.base-card`; enlace `a.base-card__full-link`; título
  `.base-search-card__title`; empresa `.base-search-card__subtitle`; ubicación
  `.job-search-card__location`; fecha `time[datetime]`.
- **Detalle:** `GET https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/{id}`;
  descripción `div.description__text` / `.show-more-less-html__markup`; se limpian
  «Show more/less».
- **Límite:** sin sesión, LinkedIn limita resultados y puede responder 429/999; el
  conector lo reporta como error del portal sin afectar al resto.

## Worker Playwright (`worker/pw_worker.py`)

- **Contrato:** `python worker/pw_worker.py --portal {laborum|bumeran|indeed} --query
  "<keyword>" --max N`. Imprime **una línea JSON** por stdout:
  `{"portal": "...", "jobs": [ScrapedJob...], "error": null | "mensaje"}`. Los logs van a
  stderr (Rust los ignora salvo en errores). Código de salida 0 si pudo ejecutar (aunque
  `error` no sea null).
- **Navegador:** Playwright lanza Chromium con locale `es-CL`, UA de Chrome, viewport de
  escritorio y script que oculta `navigator.webdriver`. En Windows usa el canal `msedge`
  por defecto (Edge ya instalado); en Linux usa el Chromium de Playwright. Si el canal
  falla, reintenta con Chromium por defecto.
- **Headless → headed:** primero intenta headless; si detecta challenge/página vacía y
  `CLJR_WORKER_HEADLESS` no es `1`, relanza en headed (ventana real). `CLJR_WORKER_HEADLESS=0`
  fuerza solo headed.
- **Resolución en Rust:** `worker_script_path()` busca `CLJR_WORKER_SCRIPT`, junto al
  ejecutable (`worker/pw_worker.py` y `pw_worker.py`), en la raíz del repo
  (`../../..` desde el exe), en el directorio actual y en `CARGO_MANIFEST_DIR`. El
  intérprete es `CLJR_PYTHON` o, si no está, `python3`/`python` en Unix y `python`/`py`
  en Windows.
- **Errores:** un portal Playwright sin Python/Playwright devuelve
  `ScraperError::Unavailable`/`Worker` claro («instala Python + pip install playwright…»)
  y no afecta a los demás portales.

## Riesgos y mantenimiento

- Los selectores y APIs internas pueden cambiar sin aviso. Los tests de
  `crates/scrapers` usan fixtures reales de `research/html/` para detectar regresiones de
  parseo; si un portal cambia, actualiza el fixture desde la página real y el conector.
- No se automatizan postulaciones ni se evaden captchas: si un portal presenta un
  desafío interactivo, el barrido lo reporta como error.
- Las ofertas y descripciones son datos de terceros: verifica siempre en el aviso
  original antes de postular.
