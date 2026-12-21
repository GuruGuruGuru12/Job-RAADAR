"""Inspect the BNE search request method/body/headers."""
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path(r"E:\JobScraper\research\html")
saved = {"n": 0}
with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=True)
    ctx = browser.new_context(locale="es-CL", viewport={"width": 1366, "height": 900})
    page = ctx.new_page()

    def on_req(r):
        if "/api/ofertas/busqueda" in r.url and "size=10" in r.url:
            print("REQ", r.method, r.url[:200])
            print("  POSTDATA:", (r.post_data or "")[:500])
            h = r.headers
            print("  HEADERS:", {k: v[:80] for k, v in h.items() if k.lower() in ("content-type", "authorization", "recaptcha", "x-api-key", "accept", "referer", "origin", "cookie")})

    def on_resp(r):
        if "/api/ofertas/busqueda" in r.url and "size=10" in r.url and saved["n"] == 1:
            body = r.text()
            (OUT / "bne_search_programador.json").write_text(body, encoding="utf-8")
            j = json.loads(body)
            print("RESP total:", j.get("totalElements"), "n:", len(j.get("content", [])))
            print("  first:", {k: j["content"][0].get(k) for k in ("id", "nombrePuesto", "fechaPublicacion")})
            saved["n"] += 1
        elif "/api/ofertas/busqueda" in r.url and "size=10" in r.url:
            saved["n"] += 1

    page.on("request", on_req)
    page.on("response", on_resp)
    page.goto("https://bne.gob.cl/buscar-empleo", wait_until="domcontentloaded", timeout=45000)
    page.wait_for_timeout(4500)
    page.locator("#profesion").fill("programador", timeout=15000)
    page.get_by_role("button", name="Buscar", exact=True).first.click(timeout=10000)
    page.wait_for_timeout(4500)
    browser.close()
