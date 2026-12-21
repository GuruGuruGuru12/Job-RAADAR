# -*- coding: utf-8 -*-
import json
from pathlib import Path
from bs4 import BeautifulSoup

H = Path(r"E:\JobScraper\research\html")

def show(label, s, n=1800):
    print(f"\n===== {label} =====")
    print((s if isinstance(s, str) else str(s))[:n])

# ---------- Chiletrabajos detail ----------
s = BeautifulSoup((H / "chiletrabajos_detail.html").read_text("utf-8", "replace"), "lxml")
d = s.select_one("#detalle-oferta")
show("CHT detail #detalle-oferta", str(d)[:5000] if d else "NONE", 5200)

# ---------- Get on Board search ----------
s = BeautifulSoup((H / "getonbrd_search.html").read_text("utf-8", "replace"), "lxml")
items = s.select("ul.gb-results-list > a.results-item")
print("\nGOB results:", len(items))
if items:
    show("GOB first card", str(items[0]), 1800)
    for i, it in enumerate(items[:5]):
        print("GOB card", i, it.get("href"), "|", it.get_text(" | ", strip=True)[:160])

# ---------- Get on Board detail ----------
s = BeautifulSoup((H / "getonbrd_detail.html").read_text("utf-8", "replace"), "lxml")
show("GOB detail title", s.title.string if s.title else None, 200)
meta = {}
for m in s.select("meta"):
    if m.get("property") or m.get("name"):
        meta[m.get("property") or m.get("name")] = (m.get("content") or "")[:150]
print("GOB meta:", json.dumps(meta, ensure_ascii=False)[:900])
jb = s.select_one("#job-body")
show("GOB job-body", jb.get_text("\n", strip=True) if jb else "NONE", 1200)
# location / modality bits
for sel in ["span.location", "span.tooltipster", "h2.size1", "p.size0.font-normal", "strong.size1", "div.gb-rich-txt", "a[href*='/empleos/']"]:
    els = s.select(sel)
    print("GOB sel", sel, len(els), [e.get_text(" ", strip=True)[:80] for e in els[:3]])
ls = s.select_one("link[rel='canonical']")
print("GOB canonical:", ls.get("href") if ls else None)
og = s.select_one("meta[property='og:title']")
print("GOB og:title:", og.get("content") if og else None)
