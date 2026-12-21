# -*- coding: utf-8 -*-
from pathlib import Path
from bs4 import BeautifulSoup

H = Path(r"E:\JobScraper\research\html")
s = BeautifulSoup((H / "ep_detail.html").read_text("utf-8", "replace"), "lxml")
for t in s.select("script, style"):
    t.decompose()
hits = s.find_all(string=lambda x: x and "Descripción del Cargo" in x)
print("hits:", len(hits))
for h in hits[:3]:
    p = h.parent
    chain = []
    cur = p
    for _ in range(8):
        chain.append((cur.name, cur.get("id"), ".".join(cur.get("class", [])[:3]), len(cur.get_text(" ", strip=True))))
        cur = cur.parent
        if cur is None:
            break
    print("CHAIN:", chain)
# find containers with decent text that include both Funciones and Requisitos
for el in s.find_all(["div", "section", "article", "main", "td", "form"]):
    t = el.get_text(" ", strip=True)
    if "Descripción del Cargo" in t and ("Funciones" in t or "Requisitos" in t) and 200 < len(t) < 12000:
        children = [c for c in el.find_all(["div", "section", "td"], recursive=False) if len(c.get_text(" ", strip=True)) > 0.7 * len(t)]
        if not children:
            print("CAND:", el.name, el.get("id"), el.get("class"), len(t), "|", t[:160])
            break
# Also headings text
for tag in ["h1", "h2", "h3", "h4"]:
    print(tag, [e.get_text(" ", strip=True)[:60] for e in s.select(tag)[:12]])
# all tables/rows summary
for el in s.select("div.panel, .panel-body, form, main, #contenido, .contenido"):
    t = el.get_text(" ", strip=True)
    print("SEL", el.name, el.get("id"), el.get("class"), len(t), t[:100].replace("\n", " "))
