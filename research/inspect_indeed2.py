# -*- coding: utf-8 -*-
from pathlib import Path
from bs4 import BeautifulSoup

H = Path(r"E:\JobScraper\research\html")
s = BeautifulSoup((H / "indeed_flow_rendered.html").read_text("utf-8", "replace"), "lxml")
cards = s.select("div.job_seen_beacon")
print("cards:", len(cards))
c = cards[0]
for t in c.select("script, style"):
    t.decompose()
txt = " ".join(c.get_text(" ", strip=True).split())
print("TEXT:", txt[:600])
for sel in ["h3.jobTitle a", "h3.jobTitle a span", "h3.jobTitle span", "[data-testid='company-name']", "[data-testid='text-location']", "[data-testid='belowJobSnippet']", "div.job-snippet", "table.jobCardShelfContainer", ".underShelfFooter", "[data-testid='attribute_snippet_testid']", "span[class*='css-']"]:
    els = c.select(sel)
    print(f"{sel}: {len(els)}")
    for e in els[:4]:
        print("   ", e.name, e.get("class"), e.get("data-testid"), repr(e.get_text(" ", strip=True)[:90]))
# links with jk
for a in s.select("a[data-jk]")[:3]:
    print("JK:", a.get("data-jk"), a.get("href")[:90] if a.get("href") else None, a.get("aria-label"))
# all text of all cards summary
rows = []
for c in cards[:6]:
    t = c.select_one("h3.jobTitle")
    comp = c.select_one("[data-testid='company-name']")
    loc = c.select_one("[data-testid='text-location']")
    a = c.select_one("a[data-jk]")
    date = c.select_one("span[data-testid='myJobsStateDate']") or c.select_one("span.date") or c.select_one("[data-testid='myJobsState']")
    snip = c.select_one("[data-testid='belowJobSnippet']")
    rows.append((t.get_text(" ", strip=True) if t else None, comp.get_text(" ", strip=True) if comp else None, loc.get_text(" ", strip=True) if loc else None, a.get("data-jk") if a else None, date.get_text(" ", strip=True) if date else None, snip.get_text(" ", strip=True)[:60] if snip else None))
for r in rows:
    print("ROW:", r)
