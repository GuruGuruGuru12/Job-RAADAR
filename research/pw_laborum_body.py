"""Probe Laborum searchV2 request body + response summary (headed)."""
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path(r"E:\JobScraper\research\html")
with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=False, args=["--disable-blink-features=AutomationControlled"])
    ctx = browser.new_context(locale="es-CL", viewport={"width": 1366, "height": 900},
                              user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
    page = ctx.new_page()
    page.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined})")

    def on_req(r):
        if "searchV2" in r.url or "fichaAvisoNormalizada" in r.url:
            print("REQ", r.method, r.url[:200])
            print("  BODY:", (r.post_data or "")[:400])
            print("  CT:", r.headers.get("content-type"), "| accept:", r.headers.get("accept"))

    def on_resp(r):
        if "searchV2" in r.url:
            try:
                j = r.json()
                print("RESP total:", j.get("total"), "n:", len(j.get("content", [])))
                c = j["content"][0]
                print("  ITEM KEYS:", list(c.keys()))
                keep = {k: c.get(k) for k in c.keys() if k not in ("detalle", "descripcion", "descripcionSimple")}
                print("  ITEM:", json.dumps(keep, ensure_ascii=False)[:1500])
            except Exception as e:
                print("  resp err", e)

    page.on("request", on_req)
    page.on("response", on_resp)
    page.goto("https://www.laborum.cl/empleos-busqueda-programador.html", wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(9000)
    print("title:", page.title()[:80])
    # in-page fetch test for detail
    res = page.evaluate("""async () => { const r = await fetch('/api/candidates/fichaAvisoNormalizada/1118686059', {headers: {accept: 'application/json'}}); return {status: r.status, ct: r.headers.get('content-type'), text: (await r.text()).slice(0, 300)}; }""")
    print("IN-PAGE DETAIL:", json.dumps(res, ensure_ascii=False)[:400])
    browser.close()
