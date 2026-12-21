# -*- coding: utf-8 -*-
import json, re
from pathlib import Path
from bs4 import BeautifulSoup

H = Path(r"E:\JobScraper\research\html")

def dump(s, n=3000):
    print((s if isinstance(s, str) else str(s))[:n])

print("########## CHT search")
s = BeautifulSoup((H / "chiletrabajos_search.html").read_text("utf-8", "replace"), "lxml")
cards = s.select("div.col-sm-12.px-0[onclick]")
print("cards", len(cards))
if cards:
    dump(cards[0], 3200)
    print("ONCLICK:", cards[0].get("onclick"))

print("\n########## GOB search")
s = BeautifulSoup((H / "getonbrd_search.html").read_text("utf-8", "replace"), "lxml")
items = s.select("ul.gb-results-list > a.results-item")
print("items", len(items))
if items:
    dump(items[0], 3000)

print("\n########## GOB detail")
s = BeautifulSoup((H / "getonbrd_detail.html").read_text("utf-8", "replace"), "lxml")
for sel in ["h1", "h2.size1", "span.tooltipster", "strong.size1", "a[href*='/companies/']", "a[href*='/empresas/']", "span.location", ".location", ".remote", ".size0", "small", "time", "div[class*='date']", "span[class*='date']", "#job-body"]:
    els = s.select(sel)
    print("SEL", sel, len(els), [e.get_text(" ", strip=True)[:80] for e in els[:6]])
print("text[:1200]:", s.get_text(" ", strip=True)[:1200])

print("\n########## Trabajando JSON")
for n in ["trabajando_flow_json0.json", "trabajando_flow_json1.json"]:
    try:
        j = json.loads((H / n).read_text("utf-8", "replace"))
        print(n, type(j).__name__, (list(j.keys()) if isinstance(j, dict) else len(j)))
        dump(json.dumps(j, ensure_ascii=False), 900)
    except Exception as e:
        print(n, "ERR", e)

print("\n########## BNE")
j = json.loads((H / "bne_search_programador.json").read_text("utf-8", "replace"))
print("BNE content[0]:", json.dumps(j["content"][0], ensure_ascii=False)[:1500])
print("BNE desc len:", [len(c.get("descripcion") or "") for c in j["content"][:5]])

print("\n########## EP detail sections")
s = BeautifulSoup((H / "ep_detail.html").read_text("utf-8", "replace"), "lxml")
for t in s.select("script, style"):
    t.decompose()
secs = s.select("section.detail-template__module")
for i, m in enumerate(secs):
    head = m.select_one(".detail-template__module-head")
    txt = " | ".join(m.get_text("\n", strip=True).split("\n")[:12])
    print(i, (head.get_text(" ", strip=True) if head else None), "::", txt[:260])

print("\n########## LinkedIn list")
s = BeautifulSoup((H / "linkedin_api.html").read_text("utf-8", "replace"), "lxml")
cards = s.select("li div.base-card") or s.select("div.base-card")
print("cards", len(cards))
if cards:
    dump(cards[0], 2800)
print("\n########## LinkedIn detail")
s = BeautifulSoup((H / "linkedin_detail.html").read_text("utf-8", "replace"), "lxml")
for sel in ["h2.topcard__title", ".topcard__flavor", ".topcard__flavor--bullet", ".topcard__flavor--metadata", "div.description__text", "section.show-more-less-html", "time"]:
    els = s.select(sel)
    print("SEL", sel, len(els), [e.get_text(" ", strip=True)[:90] for e in els[:4]])
if s.select_one("div.description__text"):
    dump(s.select_one("div.description__text").get_text("\n", strip=True)[:700])
