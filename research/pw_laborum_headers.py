# -*- coding: utf-8 -*-
import json
from playwright.sync_api import sync_playwright

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=True, args=["--disable-blink-features=AutomationControlled"])
    ctx = browser.new_context(locale="es-CL", viewport={"width": 1366, "height": 900}, user_agent=UA)
    page = ctx.new_page()
    page.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined})")
    seen = []

    def on_req(r):
        if "searchV2" in r.url or "fichaAvisoNormalizada" in r.url:
            h = {k: v for k, v in r.headers.items() if k.lower() in ("x-site-id", "x-siteid", "site-id", "x-tenant-id", "x-channel", "x-client", "content-type", "accept", "x-country", "x-portal", "x-requested-with", "origin", "referer", "x-source", "x-device")}
            print("REQ", r.method, r.url[:160])
            print("  HEADERS:", json.dumps(h, ensure_ascii=False))
            print("  ALL KEYS:", sorted(r.headers.keys()))
            seen.append(r.url)

    page.on("request", on_req)
    page.goto("https://www.laborum.cl/empleos-busqueda-programador.html", wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(9000)
    print("title:", page.title()[:80])
    # Check cookies / localStorage for site id
    info = page.evaluate("""() => {
      const out = {ls: {}, ss: {}, cookies: document.cookie};
      try { for (let i=0;i<localStorage.length;i++){const k=localStorage.key(i); out.ls[k]=(localStorage.getItem(k)||'').slice(0,120);} } catch(e){}
      try { for (let i=0;i<sessionStorage.length;i++){const k=sessionStorage.key(i); out.ss[k]=(sessionStorage.getItem(k)||'').slice(0,120);} } catch(e){}
      return out;
    }""")
    print("STORAGE:", json.dumps(info, ensure_ascii=False)[:1500])
    browser.close()
