#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Worker Playwright de cl-job-radar.

Portales con protección anti-bot que no responden a HTTP simple:
  - laborum  (Laborum Chile: API interna searchV2 + fichaAvisoNormalizada)
  - bumeran  (misma red que Laborum; se consulta el portal Laborum)
  - indeed   (Indeed Chile: tarjetas renderizadas + detalle viewjob)

Uso:
    python worker/pw_worker.py --portal laborum --query programador --max 12

Salida:
    Una única línea JSON por stdout:
    {"portal": "...", "jobs": [ScrapedJob...], "error": null | "..."}
    Los diagnósticos van a stderr.

Comportamiento:
    Intenta primero en modo headless; si detecta un desafío anti-bot (Cloudflare,
    captcha, Access Denied) cierra y reintenta con ventana visible (headed).
    Variables de entorno:
      CLJR_BROWSER_CHANNEL  canal de Chromium ("msedge", "chrome", "chromium"); en
                            Windows se usa "msedge" por defecto si no se define.
      CLJR_WORKER_WAIT_MS   espera tras cargar la página (por defecto 9000 ms).
      CLJR_WORKER_HEADLESS  "1" fuerza solo headless; "0" fuerza solo headed.
"""
from __future__ import annotations

import argparse
import datetime as _dt
import html as _html
import json
import os
import re
import sys
from html.parser import HTMLParser
from urllib.parse import quote_plus

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
BLOCK_MARKERS = (
    "just a moment",
    "attention required",
    "verify you are human",
    "captcha",
    "access denied",
    "unusual traffic",
    "checking your browser",
    "cf-chl",
    "enable javascript and cookies",
    "request blocked",
    "sorry, you have been blocked",
)


def log(*args):
    print("[pw_worker]", *args, file=sys.stderr, flush=True)


def clean_ws(s):
    return " ".join(str(s or "").split())


# ---------------------------------------------------------------------------
# HTML -> texto (sin dependencias externas)
# ---------------------------------------------------------------------------
class _TextExtractor(HTMLParser):
    BLOCKS = {
        "p", "div", "br", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6",
        "tr", "table", "section", "article", "blockquote", "hr",
    }

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.skip_depth = 0

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in ("script", "style", "noscript"):
            self.skip_depth += 1
            return
        if self.skip_depth:
            return
        if tag == "br":
            self.parts.append("\n")
        elif tag == "li":
            self.parts.append("\n- ")
        elif tag in self.BLOCKS:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in ("script", "style", "noscript"):
            if self.skip_depth:
                self.skip_depth -= 1
            return
        if self.skip_depth:
            return
        if tag in self.BLOCKS:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.skip_depth:
            self.parts.append(data)


def html_to_text(raw):
    if not raw:
        return ""
    if "<" not in raw and "&" not in raw:
        return normalize_block(raw)
    parser = _TextExtractor()
    try:
        parser.feed(raw)
        parser.close()
        text = "".join(parser.parts)
    except Exception:
        text = re.sub(r"<[^>]+>", " ", raw)
        text = _html.unescape(text)
    return normalize_block(text)


def normalize_block(text):
    lines = []
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = clean_ws(line)
        if not line:
            if lines and lines[-1] != "":
                lines.append("")
        else:
            lines.append(line)
    while lines and lines[-1] == "":
        lines.pop()
    return "\n".join(lines).strip()


def strip_accents_lower(s):
    table = str.maketrans("áàäâãéèëêíìïîóòöôõúùüûñçÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇ", "aaaaaeeeeiiiiooooouuuuncAAAAAEEEEIIIIOOOOOUUUUNC")
    return (s or "").translate(table).lower()


def is_confidencial(name):
    n = clean_ws(strip_accents_lower(name))
    if not n:
        return True
    n = re.sub(r"\b(s\.?a\.?|spa|ltda\.?|limitada|eirl|cia|compania|de|y|del|la|el|chile)\b", " ", n)
    return clean_ws(n) in ("", "confidencial", "empresa confidencial")


def parse_dmy(raw):
    """'02-12-2026' o '02-12-2026 13:07:12' -> '2026-12-02'."""
    m = re.search(r"(\d{1,2})[-/](\d{1,2})[-/](\d{4})", str(raw or ""))
    if not m:
        m2 = re.search(r"(\d{4})-(\d{2})-(\d{2})", str(raw or ""))
        if m2:
            return f"{m2.group(1)}-{m2.group(2)}-{m2.group(3)}"
        return None
    d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return None
    return f"{y:04d}-{mo:02d}-{d:02d}"


def parse_relative_date(text):
    """'Publicado hace 3 días' / 'hace 2 horas' -> 'YYYY-MM-DD' (aprox.)."""
    low = strip_accents_lower(text or "")
    m = re.search(r"hace\s+(\d+)\s+(dia|dias|hora|horas|semana|semanas|mes|meses)", low)
    if not m:
        if "hoy" in low or "just posted" in low or "recien" in low:
            return _dt.date.today().isoformat()
        return None
    n = int(m.group(1))
    unit = m.group(2)
    if unit.startswith("hora"):
        days = 0
    elif unit.startswith("dia"):
        days = n
    elif unit.startswith("semana"):
        days = n * 7
    else:
        days = n * 30
    return (_dt.date.today() - _dt.timedelta(days=days)).isoformat()


def slugify(s):
    n = re.sub(r"[^a-z0-9]+", "-", strip_accents_lower(s)).strip("-")
    return n or "programador"


# ---------------------------------------------------------------------------
# Navegador
# ---------------------------------------------------------------------------
def launch_browser(p, headless):
    channel = os.environ.get("CLJR_BROWSER_CHANNEL", "").strip() or None
    if channel is None and sys.platform.startswith("win"):
        channel = "msedge"
    args = ["--disable-blink-features=AutomationControlled", "--no-sandbox", "--disable-dev-shm-usage"]
    kwargs = {"headless": headless, "args": args}
    if channel:
        kwargs["channel"] = channel
    try:
        return p.chromium.launch(**kwargs)
    except Exception as e:
        if channel:
            log(f"no se pudo lanzar channel={channel} ({e}); probando Chromium por defecto")
            kwargs.pop("channel", None)
            return p.chromium.launch(**kwargs)
        raise


def looks_blocked(page):
    try:
        title = strip_accents_lower(page.title() or "")
    except Exception:
        title = ""
    try:
        body = strip_accents_lower(page.inner_text("body")[:4000]) if page.locator("body").count() else ""
    except Exception:
        body = ""
    hay = title + "\n" + body
    for m in BLOCK_MARKERS:
        if m in hay:
            return m
    return None


# ---------------------------------------------------------------------------
# Laborum / Bumeran
# ---------------------------------------------------------------------------
JS_LABORUM_SEARCH = """
async ({query, page, size}) => {
  try {
    const jwt = localStorage.getItem('sessionJwt') || '';
    const headers = {'Content-Type': 'application/json', 'Accept': 'application/json', 'x-site-id': 'BMCL'};
    if (jwt) headers['x-session-jwt'] = jwt;
    const r = await fetch(`/api/avisos/searchV2?pageSize=${size}&page=${page}&sort=RELEVANTES`, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({filtros: [], query: query})
    });
    return {status: r.status, text: await r.text()};
  } catch (e) { return {status: 0, text: String(e)}; }
}
"""

JS_LABORUM_DETAIL = """
async (id) => {
  try {
    const jwt = localStorage.getItem('sessionJwt') || '';
    const headers = {accept: 'application/json', 'x-site-id': 'BMCL'};
    if (jwt) headers['x-session-jwt'] = jwt;
    const r = await fetch('/api/candidates/fichaAvisoNormalizada/' + encodeURIComponent(id), {
      headers: headers
    });
    return {status: r.status, text: await r.text()};
  } catch (e) { return {status: 0, text: String(e)}; }
}
"""


def _named(v):
    """tipoTrabajo llega como texto («Full-time») o como objeto {nombre: ...}."""
    if isinstance(v, dict):
        v = v.get("nombre")
    return clean_ws(v) if isinstance(v, str) else ""


def _laborum_item_to_job(portal, item):
    ident = str(item.get("id") or "").strip()
    title = clean_ws(item.get("titulo"))
    if not ident or not title:
        return None
    empresa = clean_ws(item.get("empresa"))
    company = "" if (item.get("confidencial") or is_confidencial(empresa)) else empresa
    modality = clean_ws(item.get("modalidadTrabajo")) or None
    return {
        "source": portal,
        "external_id": ident,
        "url": f"https://www.laborum.cl/empleos/{ident}.html",
        "title": title,
        "company": company,
        "location": clean_ws(item.get("localizacion")),
        "portal_modality": modality,
        "portal_schedule": _named(item.get("tipoTrabajo")) or None,
        "salary_raw": None,
        "description": html_to_text(item.get("detalle") or ""),
        "published_at": parse_dmy(item.get("fechaPublicacion") or item.get("fechaHoraPublicacion")),
    }


def _apply_laborum_detail(job, payload):
    if not isinstance(payload, dict):
        return
    aviso = payload.get("aviso") if isinstance(payload.get("aviso"), dict) else payload
    if not isinstance(aviso, dict):
        return
    title = clean_ws(aviso.get("titulo"))
    if title:
        job["title"] = title
    empresa = aviso.get("empresa")
    if isinstance(empresa, dict):
        denom = clean_ws(empresa.get("denominacion"))
        if empresa.get("confidencial") or is_confidencial(denom):
            job["company"] = ""
        elif denom:
            job["company"] = denom
    seo = clean_ws(aviso.get("seoFriendlyUrl"))
    if seo:
        if not seo.startswith("/"):
            seo = "/" + seo
        job["url"] = "https://www.laborum.cl" + seo
    loc = aviso.get("localizacion")
    if isinstance(loc, dict):
        det = clean_ws(loc.get("detalle"))
        if det:
            job["location"] = det
    else:
        det = clean_ws(loc)
        if det:
            job["location"] = det
    mod = aviso.get("modalidadTrabajo")
    if isinstance(mod, dict):
        mod = clean_ws(mod.get("nombre"))
    if mod:
        job["portal_modality"] = clean_ws(mod)
    sched = _named(aviso.get("tipoTrabajo"))
    if sched:
        job["portal_schedule"] = sched
    desc = html_to_text(aviso.get("descripcion") or "")
    if not desc:
        desc = html_to_text(aviso.get("descripcionSimple") or "")
    if len(desc) > len(job.get("description") or ""):
        job["description"] = desc
    fecha = parse_dmy(aviso.get("fechaPublicacion") or aviso.get("fechaHoraPublicacion"))
    if fecha:
        job["published_at"] = fecha
    # Sueldo explícito si el aviso lo trae en requisitos.detalleSalario.
    req = aviso.get("requisitos")
    if isinstance(req, dict):
        sal = req.get("salario")
        if isinstance(sal, dict):
            minimo = sal.get("salarioMinimo")
            maximo = sal.get("salarioMaximo")
            if minimo:
                if maximo:
                    job["salary_raw"] = f"${minimo} - ${maximo}"
                else:
                    job["salary_raw"] = f"${minimo}"


def scrape_laborum(page, portal, query, max_items):
    """Devuelve (jobs, None) o (None, motivo) si el portal bloqueó."""
    url = f"https://www.laborum.cl/empleos-busqueda-{slugify(query)}.html"
    log(f"[{portal}] abriendo {url}")
    page.goto(url, wait_until="domcontentloaded", timeout=60000)
    wait_ms = int(os.environ.get("CLJR_WORKER_WAIT_MS", "9000"))
    page.wait_for_timeout(wait_ms)
    blocked = looks_blocked(page)
    if blocked:
        return None, f"bloqueo anti-bot al cargar la página ({blocked})"
    # La API interna tolera hasta 20 por página; pedimos de a 20.
    jobs = []
    seen = set()
    api_page = 0
    while len(jobs) < max_items and api_page < 5:
        res = page.evaluate(JS_LABORUM_SEARCH, {"query": query, "page": api_page, "size": 20})
        status = int(res.get("status") or 0)
        if status != 200:
            if not jobs:
                return None, f"searchV2 respondió HTTP {status}: {str(res.get('text'))[:160]}"
            break
        try:
            data = json.loads(res.get("text") or "{}")
        except Exception as e:
            return None, f"searchV2 devolvió JSON inválido: {e}"
        content = data.get("content") or []
        if not content:
            break
        added = 0
        for item in content:
            if len(jobs) >= max_items:
                break
            job = _laborum_item_to_job(portal, item)
            if not job or job["external_id"] in seen:
                continue
            seen.add(job["external_id"])
            jobs.append(job)
            added += 1
        if added == 0:
            break
        api_page += 1
    # Detalle por aviso (descripción completa, URL SEO, empresa, modalidad).
    for job in jobs:
        try:
            res = page.evaluate(JS_LABORUM_DETAIL, job["external_id"])
            if int(res.get("status") or 0) == 200:
                _apply_laborum_detail(job, json.loads(res.get("text") or "null"))
        except Exception as e:
            log(f"[{portal}] detalle {job['external_id']} falló: {e}")
    return jobs, None


# ---------------------------------------------------------------------------
# Indeed Chile
# ---------------------------------------------------------------------------
JS_INDEED_CARDS = """
() => Array.from(document.querySelectorAll('div.job_seen_beacon')).map(c => {
  const a = c.querySelector('a[data-jk]');
  const t = c.querySelector('h3.jobTitle span') || c.querySelector('h3.jobTitle');
  const comp = c.querySelector("[data-testid='company-name']");
  const loc = c.querySelector("[data-testid='text-location']");
  const date = c.querySelector("span.date") || c.querySelector("[data-testid='myJobsStateDate']");
  return {
    jk: a ? a.getAttribute('data-jk') : null,
    title: t ? t.innerText.trim() : '',
    company: comp ? comp.innerText.trim() : '',
    location: loc ? loc.innerText.trim() : '',
    date: date ? date.innerText.trim() : '',
  };
}).filter(x => x.jk && x.title)
"""

JS_INDEED_DETAIL = """
() => {
  // Panel derecho de resultados (la navegación directa a /viewjob redirige a login).
  const pane = document.querySelector('#jobsearch-ViewjobPaneWrapper') || document;
  const content = pane.querySelector("[data-testid='viewjob-job-content']");
  let desc = '';
  if (content) {
    const kids = Array.from(content.children);
    // El bloque más largo es la descripción completa (los demás son resumen/enlaces).
    desc = kids.map(k => (k.innerText || '').trim()).sort((a, b) => b.length - a.length)[0] || '';
    if (!desc) desc = content.innerText || '';
  }
  desc = desc.replace(/^Descripción completa del empleo\\s*/i, '').trim();
  const title = pane.querySelector("[data-testid='vj-job-title']");
  const meta = pane.querySelector("[data-testid='company-info-metadata']");
  return {
    description: desc,
    title: title ? title.innerText : '',
    meta: meta ? meta.innerText : '',
  };
}
"""


def _indeed_jobs_from_cards(cards, max_items):
    jobs = []
    seen = set()
    for c in cards:
        if len(jobs) >= max_items:
            break
        jk = clean_ws(c.get("jk"))
        title = clean_ws(c.get("title"))
        if not jk or not title or jk in seen:
            continue
        seen.add(jk)
        company = clean_ws(c.get("company"))
        if is_confidencial(company):
            company = ""
        jobs.append({
            "source": "indeed",
            "external_id": jk,
            "url": f"https://cl.indeed.com/viewjob?jk={jk}",
            "title": title,
            "company": company,
            "location": clean_ws(c.get("location")),
            "portal_modality": None,
            "salary_raw": None,
            "description": "",
            "published_at": parse_relative_date(c.get("date")),
        })
    return jobs


def scrape_indeed(page, portal, query, max_items):
    """Devuelve (jobs, None) o (None, motivo) si el portal bloqueó."""
    url = f"https://cl.indeed.com/jobs?q={quote_plus(query)}&l=Chile"
    log(f"[{portal}] abriendo {url}")
    page.goto(url, wait_until="domcontentloaded", timeout=60000)
    wait_ms = int(os.environ.get("CLJR_WORKER_WAIT_MS", "9000"))
    page.wait_for_timeout(min(wait_ms, 7000))
    blocked = looks_blocked(page)
    if blocked:
        return None, f"bloqueo anti-bot al cargar la búsqueda ({blocked})"
    try:
        page.mouse.wheel(0, 1600)
    except Exception:
        pass
    page.wait_for_timeout(1500)
    try:
        cards = page.evaluate(JS_INDEED_CARDS) or []
    except Exception as e:
        return None, f"no se pudieron leer las tarjetas: {e}"
    if not cards:
        blocked = looks_blocked(page)
        if blocked:
            return None, f"bloqueo anti-bot ({blocked})"
        return [], None
    jobs = _indeed_jobs_from_cards(cards, max_items)
    # Detalle: al hacer clic en la tarjeta, Indeed carga el aviso en el panel derecho
    # (#jobsearch-ViewjobPaneWrapper). Navegar directo a /viewjob redirige a login.
    for job in jobs:
        jk = job["external_id"]
        try:
            link = page.locator(f'a[data-jk="{jk}"]').first
            if link.count() == 0:
                continue
            link.scroll_into_view_if_needed(timeout=4000)
            link.click(timeout=6000)
            try:
                page.wait_for_function(
                    "(jk) => location.search.includes('vjk=' + jk)",
                    arg=jk,
                    timeout=8000,
                )
            except Exception:
                pass
            page.wait_for_timeout(1800)
            detail = page.evaluate(JS_INDEED_DETAIL) or {}
            desc = normalize_block(detail.get("description") or "")
            if desc:
                job["description"] = desc
            if not job["company"]:
                meta = clean_ws(detail.get("meta") or "")
                # "Empresa · 4.1 Santiago de Chile, Región Metropolitana"
                if meta:
                    comp = clean_ws(re.split(r"\s*[·•]\s*", meta)[0])
                    if comp and not is_confidencial(comp):
                        job["company"] = comp
        except Exception as e:
            log(f"[{portal}] detalle {jk} falló: {e}")
    return jobs, None


# ---------------------------------------------------------------------------
# Orquestación
# ---------------------------------------------------------------------------
def scrape(portal, query, max_items):
    from playwright.sync_api import sync_playwright

    query = clean_ws(query) or "programador"
    forced = os.environ.get("CLJR_WORKER_HEADLESS", "").strip()
    if forced in ("1", "true", "si", "sí"):
        attempts = [True]
    elif forced in ("0", "false", "no"):
        attempts = [False]
    else:
        attempts = [True, False]

    last_err = None
    with sync_playwright() as p:
        for headless in attempts:
            log(f"[{portal}] intento headless={headless}")
            try:
                browser = launch_browser(p, headless)
            except Exception as e:
                last_err = f"no se pudo iniciar el navegador Playwright (headless={headless}): {e}"
                log(last_err)
                continue
            try:
                ctx = browser.new_context(
                    locale="es-CL",
                    viewport={"width": 1366, "height": 900},
                    user_agent=UA,
                )
                page = ctx.new_page()
                page.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined})")
                if portal in ("laborum", "bumeran"):
                    jobs, err = scrape_laborum(page, portal, query, max_items)
                else:
                    jobs, err = scrape_indeed(page, portal, query, max_items)
                if jobs is not None:
                    log(f"[{portal}] {len(jobs)} avisos (headless={headless})")
                    return jobs, None
                last_err = err or "el portal no devolvió resultados"
                log(f"[{portal}] intento fallido (headless={headless}): {last_err}")
            except Exception as e:
                last_err = f"{type(e).__name__}: {str(e)[:400]}"
                log(f"[{portal}] excepción (headless={headless}): {last_err}")
            finally:
                try:
                    browser.close()
                except Exception:
                    pass
    return [], last_err or "sin resultados"


def main():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass
    parser = argparse.ArgumentParser(description="Worker Playwright de cl-job-radar")
    parser.add_argument("--portal", required=True, choices=["laborum", "bumeran", "indeed"])
    parser.add_argument("--query", default="programador")
    parser.add_argument("--max", type=int, default=12)
    args = parser.parse_args()
    max_items = max(1, min(int(args.max or 12), 50))
    try:
        jobs, error = scrape(args.portal, args.query, max_items)
    except Exception as e:
        jobs, error = [], f"{type(e).__name__}: {str(e)[:400]}"
    print(json.dumps({"portal": args.portal, "jobs": jobs, "error": error}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
