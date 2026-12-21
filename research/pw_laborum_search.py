"""Drive Laborum home search and capture resulting URL + API calls + job links."""
from pathlib import Path
from bs4 import BeautifulSoup
from playwright.sync_api import sync_playwright

OUT = Path(r"E:\JobScraper\research\html")
with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=True)
    ctx = browser.new_context(locale="es-CL", viewport={"width": 1366, "height": 900})
    page = ctx.new_page()
    api = []

    def on_resp(r):
        if any(k in r.url for k in ("/api/", "empleos", "ofertas", "search")) and "laborum" in r.url and not any(x in r.url for x in ("rum?", "newrelic", "getsitecontrol", "doubleclick")):
            ct = r.headers.get("content-type", "")
            api.append((r.status, r.request.method, ct[:30], len(r.body()) if r.status != 204 else 0, r.url[:200]))
            if "json" in ct and r.status == 200 and len(api) < 30:
                try:
                    body = r.text()
                    if len(body) < 400_000 and ("aviso" in r.url or "ficha" in r.url or "buscar" in r.url or "search" in r.url or "empleo" in r.url):
                        (OUT / "laborum_xhr.json").write_text(body, encoding="utf-8")
                except Exception:
                    pass

    page.on("response", on_resp)
    page.goto("https://www.laborum.cl/", wait_until="domcontentloaded", timeout=45000)
    page.wait_for_timeout(6000)
    (OUT / "laborum_home_rendered.html").write_text(page.content(), encoding="utf-8")
    print("TITLE", page.title())
    for i in page.locator("input").all()[:12]:
        try:
            print("INPUT", i.get_attribute("type"), repr(i.get_attribute("placeholder")), i.get_attribute("name"), i.get_attribute("id"))
        except Exception:
            pass
    try:
        inp = page.locator("input[placeholder*='palabra clave'], input[placeholder*='puesto'], input[type='search'], input[type='text']").first
        inp.fill("programador", timeout=10000)
        page.wait_for_timeout(800)
        page.keyboard.press("Enter")
        page.wait_for_timeout(6000)
        print("URL after:", page.url)
        html = page.content()
        (OUT / "laborum_search_rendered.html").write_text(html, encoding="utf-8")
        s = BeautifulSoup(html, "lxml")
        seen = set()
        for a in s.find_all("a", href=True):
            h = a["href"]
            if ("/empleos/" in h or "/aviso" in h or "/oferta" in h) and h not in seen:
                seen.add(h)
                print("  LINK", h[:130], "|", a.get_text(" ", strip=True)[:60])
                if len(seen) >= 8:
                    break
    except Exception as e:
        print("interact ERR", type(e).__name__, str(e)[:200])
    print("--- API calls")
    for a in api[:30]:
        print("  ", a)
    browser.close()
