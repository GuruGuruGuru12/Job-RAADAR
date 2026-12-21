import json
import re
from pathlib import Path
from bs4 import BeautifulSoup

base = Path(r"E:\JobScraper\research\html")
s = BeautifulSoup((base / "getonbrd_detail.html").read_text("utf-8", errors="replace"), "lxml")
print("== GetOnBoard detail")
print("title:", s.title.string if s.title else None)
for sc in s.select('script[type="application/ld+json"]')[:4]:
    txt = sc.string or ""
    print("LD len", len(txt), txt[:1500].replace("\n", " "))
print("h1:", [h.get_text(" ", strip=True) for h in s.select("h1")][:3])
for sel in ["[data-controller*='job']", ".job-description", "#job-description", "[class*='description']", "main"]:
    els = s.select(sel)
    print("sel", sel, len(els), [(e.get("class"), len(e.get_text(' ', strip=True))) for e in els[:3]])

print()
print("== LinkedIn detail")
s = BeautifulSoup((base / "linkedin_detail.html").read_text("utf-8", errors="replace"), "lxml")
print("title:", s.title.string if s.title else None)
for sel in ["div.description__text", "section.show-more-less-html", ".show-more-less-html__markup", "div.job-details-jobs-unified-top-card__container--two-pane", "h2", ".topcard__flavor"]:
    els = s.select(sel)
    print("sel", sel, len(els), [e.get_text(" ", strip=True)[:100] for e in els[:2]])
print("text[:900]:", s.get_text(" ", strip=True)[:900])
