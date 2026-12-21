"""Drive Laborum home search UI, print resulting URL, XHRs and job links."""
from pathlib import Path
from bs4 import BeautifulSoup
from playwright.sync_api import sync_playwright

OUT = Path(r"E:\JobScraper\research\html")
xhr = []
with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=False, args=["--disable-blink-features=AutomationControlled"])
    ctx = browser.new_context(locale="es-CL", viewport={"width": 1366, "height": 900}, user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
    page = ctx.new_page()
    page.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined})")

    def on_resp(r):
        if "laborum.cl/api/" in r.url or ("laborum.cl" in r.url and "json" in r.headers.get("content-type", "")):
            if not any(x in r.url for x in ("rum?", "datosPostulante", "newrelic")):
                xhr.append((r.status, r.request.method, r.url[:230]))
                ct = r.headers.get("content-type", "")
                if "json" in ct and r.status == 200 and len(xhr) <= 14:
                    try:
                        (OUT / f"laborum_flow_{len(xhr)}.json").write_text(r.text(), encoding="utf-8")
                    except Exception:
                        pass

    page.on("response", on_resp)
    page.goto("https://www.laborum.cl/", wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(9000)
    print("HOME title:", page.title()[:80], "url:", page.url[:80])
    inputs = page.locator("input:visible")
    print("visible inputs:", inputs.count())
    for i in range(min(inputs.count(), 8)):
        el = inputs.nth(i)
        print("  IN", i, el.get_attribute("type"), repr(el.get_attribute("placeholder")), el.get_attribute("name"), el.get_attribute("id"))
    try:
        kw = page.locator("input:visible").first
        kw.fill("programador", timeout=8000)
        page.wait_for_timeout(1200)
        page.keyboard.press("Enter")
        page.wait_for_timeout(9000)
        print("URL after Enter:", page.url)
        html = page.content()
        (OUT / "laborum_flow_search.html").write_text(html, encoding="utf-8")
        s = BeautifulSoup(html, "lxml")
        seen = []
        for a in s.find_all("a", href=True):
            h = a["href"]
            if any(k in h for k in ("/empleos/", "/aviso", "/oferta")) and h not in seen:
                seen.append(h)
        print("job links:", len(seen))
        for h in seen[:10]:
            print("  LINK", h[:140])
        print("text[:400]:", s.get_text(" ", strip=True)[:400])
        # Click first job if found to see detail URL
        if seen:
            page.goto(seen[0] if seen[0].startswith("http") else "https://www.laborum.cl" + seen[0], wait_until="domcontentloaded", timeout=45000)
            page.wait_for_timeout(8000)
            (OUT / "laborum_flow_detail.html").write_text(page.content(), encoding="utf-8")
            print("DETAIL url:", page.url[:140], "title:", page.title()[:80])
    except Exception as e:
        print("interact ERR", type(e).__name__, str(e)[:250])
    print("--- XHR")
    for x in xhr[:25]:
        print("  ", x)
    browser.close()
