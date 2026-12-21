"""Drive BNE search box and capture the resulting API calls."""
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path(r"E:\JobScraper\research\html")
with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=True)
    ctx = browser.new_context(locale="es-CL", viewport={"width": 1366, "height": 900})
    page = ctx.new_page()

    def on_resp(r):
        if "/api/ofertas" in r.url and "busqueda" in r.url:
            try:
                body = r.text()
                print("BUSQUEDA", r.status, r.url[:300], "len", len(body))
                (OUT / "bne_search_result.json").write_text(body, encoding="utf-8")
            except Exception as e:
                print("  err", e)

    page.on("response", on_resp)
    page.goto("https://bne.gob.cl/buscar-empleo", wait_until="domcontentloaded", timeout=45000)
    page.wait_for_timeout(5000)
    page.locator("#profesion").fill("programador", timeout=15000)
    page.get_by_role("button", name="Buscar", exact=True).first.click(timeout=10000)
    page.wait_for_timeout(5000)
    print("URL after:", page.url)
    html = page.content()
    (OUT / "bne_search_rendered.html").write_text(html, encoding="utf-8")
    from bs4 import BeautifulSoup
    s = BeautifulSoup(html, "lxml")
    for a in s.select("a[href*='/ofertas/']")[:6]:
        print("  LINK", a.get("href"), "|", a.get_text(" ", strip=True)[:70])
    # detail page probe
    links = [a.get("href") for a in s.select("a[href*='/ofertas/']")][:1]
    if links:
        href = links[0]
        if href.startswith("/"):
            href = "https://bne.gob.cl" + href
        page.goto(href, wait_until="domcontentloaded", timeout=45000)
        page.wait_for_timeout(4000)
        dhtml = page.content()
        (OUT / "bne_detail_rendered.html").write_text(dhtml, encoding="utf-8")
        ds = BeautifulSoup(dhtml, "lxml")
        print("DETAIL text[:900]:", ds.get_text(" ", strip=True)[:900])
    browser.close()
