"""Probe a JS-heavy page with Playwright (system Edge), log XHR/fetch calls, save rendered HTML."""
import sys
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path(r"E:\JobScraper\research\html")
name, url = sys.argv[1], sys.argv[2]
BODY_LIMIT = 100_000  # save JSON bodies up to ~100KB
call_count = 0

with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=True, args=["--disable-blink-features=AutomationControlled"])
    ctx = browser.new_context(locale="es-CL", user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", viewport={"width": 1366, "height": 900})
    page = ctx.new_page()
    calls = []

    def on_response(resp):
        global call_count
        try:
            rt = resp.request.resource_type
            ct = resp.headers.get("content-type", "")
            if rt in ("xhr", "fetch") or "json" in ct:
                entry = {"url": resp.url[:300], "status": resp.status, "ct": ct[:50], "rt": rt}
                calls.append(entry)
                if "json" in ct and call_count < 12:
                    try:
                        body = resp.text()
                        entry["len"] = len(body)
                        if len(body) < BODY_LIMIT:
                            (OUT / f"{name}_xhr{call_count}.json").write_text(body, encoding="utf-8")
                            call_count += 1
                    except Exception as e:
                        entry["err"] = str(e)[:80]
        except Exception:
            pass

    page.on("response", on_response)
    try:
        page.goto(url, wait_until="domcontentloaded", timeout=45000)
        page.wait_for_timeout(7000)
        try:
            page.mouse.wheel(0, 2500)
            page.wait_for_timeout(2500)
        except Exception:
            pass
        title = page.title()
        html = page.content()
        (OUT / f"{name}_rendered.html").write_text(html, encoding="utf-8")
        print(f"{name}: title={title[:90]!r} rendered_len={len(html)} xhr={len(calls)}")
        for c in calls[:40]:
            print("  XHR", c.get("status"), c.get("rt"), c.get("len", ""), c["url"][:220])
    except Exception as e:
        print(f"{name}: ERR {type(e).__name__}: {str(e)[:200]}")
    browser.close()
