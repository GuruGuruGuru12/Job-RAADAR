from pathlib import Path
from bs4 import BeautifulSoup

p = Path(r"E:\JobScraper\research\html\indeed_flow_rendered.html")
s = BeautifulSoup(p.read_text("utf-8", errors="replace"), "lxml")
print("title:", s.title.string if s.title else None)
for sel in ["div.job_seen_beacon", "li.css-5lfssm", "[data-testid='slider_item']", "a[data-jk]", "a[href*='jk=']", "h2.jobTitle", "[data-testid='company-name']", "[data-testid='text-location']", ".job-snippet", "div.job_seen_beacon .job-snippet"]:
    els = s.select(sel)
    print(f"{sel!r}: {len(els)}")
cards = s.select("div.job_seen_beacon") or s.select("li.css-5lfssm")
if cards:
    c = cards[0]
    print("CARD HTML:\n", str(c)[:3200])
    print("\nCARD TEXT:", c.get_text(" | ", strip=True)[:500])
# mosaic json?
for sc in s.select("script[type='application/json']")[:3]:
    print("JSON script len:", len(sc.string or ""), sc.get("id"))
