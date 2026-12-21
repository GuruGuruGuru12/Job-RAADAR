# -*- coding: utf-8 -*-
import re
from pathlib import Path
from bs4 import BeautifulSoup

H = Path(r"E:\JobScraper\research\html")
s = BeautifulSoup((H / "chiletrabajos_search.html").read_text("utf-8", "replace"), "lxml")
print("title:", s.title.string if s.title else None)
for f in s.select("form"):
    print("FORM", f.get("action"), f.get("method"), [(i.get("name"), i.get("placeholder")) for i in f.select("input, select")][:8])
cards = s.select("div.col-sm-12.px-0[onclick]")
for c in cards[:6]:
    h2 = c.select_one("h2.title a")
    metas = c.select("h3.meta")
    print("CARD:", h2.get_text(" ", strip=True) if h2 else None, "|", [m.get_text(" | ", strip=True) for m in metas], "|", h2.get("href") if h2 else None)

# Chiletrabajos detail: list direct divs inside .p-x-3
s = BeautifulSoup((H / "chiletrabajos_detail.html").read_text("utf-8", "replace"), "lxml")
for t in s.select("script, style, noscript"):
    t.decompose()
det = s.select_one("#detalle-oferta .job-item.detalle")
px = det.select_one("div.p-x-3")
print("\nDETAIL p-x-3 children:")
for ch in px.find_all("div", recursive=False):
    print("  DIV", ch.get("class"), "len", len(ch.get_text(" ", strip=True)), "|", ch.get_text(" ", strip=True)[:100].replace("\n", " "))
body = px.find_all("div", recursive=False)[2]
print("BODY inner:", str(body)[:600])
print("BODY text:", body.get_text("\n", strip=True)[:800])
# meta of detail: h3.meta
for m in det.select("h3.meta"):
    print("META:", [a.get_text(" ", strip=True) for a in m.select("a")], "TEXT:", m.get_text(" | ", strip=True)[:120])
# canonical
for l in s.select("link[rel='canonical']"):
    print("CANONICAL", l.get("href"))

# getonbrd search URL from fixture
s = BeautifulSoup((H / "getonbrd_search.html").read_text("utf-8", "replace"), "lxml")
can = s.select_one("link[rel='canonical']")
print("\nGOB canonical:", can.get("href") if can else None, "title:", s.title.string if s.title else None)
print("GOB search2 canonical:", (BeautifulSoup((H / "getonbrd_search2.html").read_text("utf-8", "replace"), "lxml").select_one("link[rel='canonical']") or {}).get("href") if True else "")

# trabajando search URL canonical
s = BeautifulSoup((H / "trabajando_flow_rendered.html").read_text("utf-8", "replace"), "lxml")
can = s.select_one("link[rel='canonical']")
print("TRAB canonical:", can.get("href") if can else None, "title:", s.title.string if s.title else None)
