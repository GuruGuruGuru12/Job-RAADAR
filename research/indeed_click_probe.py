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
    print("list title:", page.title()[:90], "url:", page.url[:120])
    card = page.locator("div.job_seen_beacon").first
    print("card count:", page.locator("div.job_seen_beacon").count())
    link = card.locator("a[data-jk]").first
    print("LINK href:", link.get_attribute("href")[:120] if link.get_attribute("href") else None, "target:", link.get_attribute("target"))
    # Try clicking the title anchor inside first card
    title_link = card.locator("h3.jobTitle a").first
    print("TITLE link href:", (title_link.get_attribute("href") or "")[:160], "target:", title_link.get_attribute("target"))
    title_link.click()
    page.wait_for_timeout(6000)
    print("after click title:", page.title()[:90], "url:", page.url[:140])
    for pg in ctx.pages:
        print("  page:", pg.url[:140], "title:", pg.title()[:70])
    # maybe new tab
    target = ctx.pages[-1]
    target.wait_for_timeout(4000)
    print("TARGET title:", target.title()[:90], "url:", target.url[:140])
    for sel in ["#jobDescriptionText", ".jobsearch-JobComponent-description", "[data-testid='jobDescription']", "main", "h1"]:
        els = target.locator(sel)
        n = els.count()
        print("SEL", sel, n, [els.nth(i).inner_text()[:100].replace("\n", " ") for i in range(min(n, 2))])
    body = target.inner_text("body")[:400].replace("\n", " | ")
    print("BODY:", body)
    (OUT / "indeed_after_click.html").write_text(target.content(), encoding="utf-8")
    browser.close()
