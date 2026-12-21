"""Headed browser probe to see if Cloudflare lets a real-looking window through."""
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path(r"E:\JobScraper\research\html")
name, url = sys.argv[1], sys.argv[2]
wait_ms = int(sys.argv[3]) if len(sys.argv) > 3 else 12000
with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=False, args=["--disable-blink-features=AutomationControlled", "--start-maximized"])
    ctx = browser.new_context(locale="es-CL", viewport=None, user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
    page = ctx.new_page()
    page.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined})")
    xhr = []

    def on_resp(r):
        if any(k in r.url for k in ("/api/", "graphql", "search", "ofertas", "busqueda")) and not any(x in r.url for x in ("rum?", "newrelic", "clarity", "doubleclick", "google", "netcore", "getsitecontrol")):
            if "laborum" in r.url or "trabajando" in r.url or "indeed" in r.url or "bumeran" in r.url:
                ct = r.headers.get("content-type", "")
                if "json" in ct or "/api/" in r.url:
                    xhr.append((r.status, r.request.method, ct[:25], r.url[:220]))

    page.on("response", on_resp)
    try:
        page.goto(url, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_timeout(wait_ms)
        html = page.content()
        (OUT / f"{name}_headed.html").write_text(html, encoding="utf-8")
        print(f"{name}: title={page.title()[:100]!r} len={len(html)} final={page.url[:140]}")
        from bs4 import BeautifulSoup
        s = BeautifulSoup(html, "lxml")
        links = []
        for a in s.find_all("a", href=True):
            h = a["href"]
            if any(k in h for k in ("/empleos/", "/aviso", "/oferta", "/trabajo-empleo/", "/jobs/", "viewjob", "jk=")) and h not in links:
                links.append(h)
        print("  links:", len(links), [l[:90] for l in links[:8]])
        print("  text[:300]:", s.get_text(" ", strip=True)[:300])
    except Exception as e:
        print(f"{name}: ERR {type(e).__name__} {str(e)[:200]}")
    for x in xhr[:20]:
        print("  XHR", x)
    browser.close()
