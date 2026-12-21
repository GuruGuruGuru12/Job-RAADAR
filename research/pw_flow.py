"""Generic headed probe: open URL, wait, log JSON/XHR calls, save rendered HTML and sample links."""
import json
import sys
from pathlib import Path
from bs4 import BeautifulSoup
from playwright.sync_api import sync_playwright

OUT = Path(r"E:\JobScraper\research\html")
name, url = sys.argv[1], sys.argv[2]
wait_ms = int(sys.argv[3]) if len(sys.argv) > 3 else 9000
host_filter = sys.argv[4] if len(sys.argv) > 4 else ""
if isinstance(host_filter, str) and host_filter.startswith("sys."):
    host_filter = ""
calls = []
saved = {"n": 0}

with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=False, args=["--disable-blink-features=AutomationControlled"])
    ctx = browser.new_context(locale="es-CL", viewport={"width": 1366, "height": 900},
                              user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
    page = ctx.new_page()
    page.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined})")

    def on_resp(r):
        try:
            ct = r.headers.get("content-type", "")
            if "json" not in ct:
                return
            if any(x in r.url for x in ("newrelic", "nr-data", "clarity", "doubleclick", "google", "netcore", "getsitecontrol", "hotjar", "segment")):
                return
            if host_filter and host_filter not in r.url:
                return
            body = ""
            if r.status == 200 and saved["n"] < 10:
                try:
                    body = r.text()
                    if len(body) > 300:
                        (OUT / f"{name}_json{saved['n']}.json").write_text(body, encoding="utf-8")
                        saved["n"] += 1
                except Exception:
                    pass
            calls.append((r.status, r.request.method, len(body), r.url[:230]))
        except Exception:
            pass

    page.on("response", on_resp)
    try:
        page.goto(url, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_timeout(wait_ms)
        try:
            page.mouse.wheel(0, 1800)
            page.wait_for_timeout(2500)
        except Exception:
            pass
        html = page.content()
        (OUT / f"{name}_rendered.html").write_text(html, encoding="utf-8")
        print(f"{name}: title={page.title()[:90]!r} len={len(html)} final={page.url[:130]}")
        s = BeautifulSoup(html, "lxml")
        seen = []
        for a in s.find_all("a", href=True):
            h = a["href"]
            if any(k in h for k in ("/empleos/", "/aviso", "/oferta", "/trabajo-empleo/", "/trabajo/", "/jobs/", "viewjob", "jk=", "/descripcion")) and h not in seen:
                seen.append(h)
        print("  job links:", len(seen), [x[:100] for x in seen[:10]])
        print("  text[:260]:", s.get_text(" ", strip=True)[:260])
    except Exception as e:
        print(f"{name}: ERR {type(e).__name__} {str(e)[:200]}")
    print("--- JSON calls")
    for c in calls[:25]:
        print("  ", c)
    browser.close()
