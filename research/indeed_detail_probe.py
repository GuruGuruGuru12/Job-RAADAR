# -*- coding: utf-8 -*-
from pathlib import Path
from playwright.sync_api import sync_playwright

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
OUT = Path(r"E:\JobScraper\research\html")
with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=True, args=["--disable-blink-features=AutomationControlled"])
    ctx = browser.new_context(locale="es-CL", viewport={"width": 1366, "height": 900}, user_agent=UA)
    page = ctx.new_page()
    page.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined})")
    page.goto("https://cl.indeed.com/jobs?q=programador&l=Chile", wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(6000)
    print("list title:", page.title())
    page.goto("https://cl.indeed.com/viewjob?jk=fe7fe6673b44a051", wait_until="domcontentloaded", timeout=45000)
    page.wait_for_timeout(6000)
    print("detail title:", page.title())
    print("url:", page.url)
    html = page.content()
    (OUT / "indeed_detail_rendered.html").write_text(html, encoding="utf-8")
    for sel in ["#jobDescriptionText", "[class*='jobDescriptionText']", ".jobsearch-JobComponent-description", "[data-testid='jobDescription']", "#jobDescription", "main", "h1", "h2"]:
        els = page.locator(sel)
        n = els.count()
        print("SEL", sel, n, [els.nth(i).inner_text()[:80].replace("\n", " ") for i in range(min(n, 3))])
    body = page.inner_text("body")[:500]
    print("BODY:", body.replace("\n", " | "))
    browser.close()
