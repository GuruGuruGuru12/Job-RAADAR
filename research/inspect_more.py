# -*- coding: utf-8 -*-
import json, re
from pathlib import Path
from bs4 import BeautifulSoup

H = Path(r"E:\JobScraper\research\html")

def show(label, s, n=1500):
    print(f"\n===== {label} =====")
    print((s if isinstance(s, str) else str(s))[:n])

print("##### Computrabajo detail")
s = BeautifulSoup((H / "computrabajo_detail.html").read_text("utf-8", "replace"), "lxml")
for t in s.select("script, style, noscript"):
    t.decompose()
for sel in ["div[div-link='oferta']", "div.box_detail", "main", "section.box_detail", "[data-company-offerdescription]", "div.offer_description", "p.mbB", "p.fwB", "ul.disc li", "p.fc_aux", "div.mbB span.tag", "span.tag", "h1", "h2"]:
    els = s.select(sel)
    print("CT SEL", sel, len(els), [re.sub(r"\s+", " ", e.get_text(" ", strip=True))[:70] for e in els[:4]])
h1 = s.select_one("h1")
print("h1:", h1.get_text(" ", strip=True) if h1 else None)
# find element containing "Requerimientos" or "Descripción"
for el in s.find_all(["div", "section"]):
    t = el.get_text(" ", strip=True)
    if ("Requerimientos" in t or "Funciones" in t) and 200 < len(t) < 6000:
        child_big = any(len(c.get_text(" ", strip=True)) > 0.8 * len(t) for c in el.find_all(["div", "section"], recursive=False))
        if not child_big:
            print("CT CAND", el.name, el.get("class"), len(t), "|", t[:220])
            break

print("\n##### Chiletrabajos detail")
s = BeautifulSoup((H / "chiletrabajos_detail.html").read_text("utf-8", "replace"), "lxml")
for t in s.select("script, style, noscript"):
    t.decompose()
det = s.select_one("#detalle-oferta .job-item.detalle")
for sel in [".botones-desc", "div.p-x-3 > div", "p", "li", "b", "strong", "h3"]:
    els = det.select(sel) if det else []
    print("CHT SEL", sel, len(els), [re.sub(r"\s+", " ", e.get_text(" ", strip=True))[:80] for e in els[:5]])
# candidate body container
for el in det.find_all("div"):
    t = el.get_text(" ", strip=True)
    if len(t) > 400 and not any(len(c.get_text(" ", strip=True)) > 0.85 * len(t) for c in el.find_all("div", recursive=False)):
        print("CHT BODY CAND", el.get("class"), len(t), "|", t[:160])
        par = el.parent
        print("   parent:", par.name, par.get("class"), len(par.get_text(" ", strip=True)))
        break

print("\n##### BNE salary types")
j = json.loads((H / "bne_search_programador.json").read_text("utf-8", "replace"))
sal = [(c.get("nombrePuesto"), c.get("rangoSalarial"), c.get("mostrarSueldo"), c.get("tipoTrabajo"), c.get("jornadaLaboral")) for c in j["content"]]
for x in sal[:10]:
    print("  ", x)
print("totalElements", j.get("totalElements"), "totalPages", j.get("totalPages"), "size", j.get("size"))

print("\n##### Trabajando links / slugs")
raw = (H / "trabajando_flow_rendered.html").read_text("utf-8", "replace")
links = sorted(set(re.findall(r'href="([^"]*(?:trabajo|empleo|oferta)[^"]*)"', raw)))
print("links", len(links))
for l in links[:25]:
    print("  ", l[:150])
j = json.loads((H / "trabajando_flow_json2.json").read_text("utf-8", "replace"))
print("detail slug:", j.get("slug"), "| fecha:", j.get("fechaPublicacion"), j.get("fechaPublicacionFormatoIngles"))

print("\n##### Empleos Publicos API item keys again")
j = json.loads((H / "ep_api2.json").read_text("utf-8", "replace"))
print("EP items:")
for it in j["data"]:
    print("  ", it.get("Cargo")[:70], "|", it.get("Renta Bruta"), "|", it.get("Región"), "|", it.get("Ciudad"), "|", it.get("url", "")[-50:])
# check ep_filters.json shape
try:
    f = json.loads((H / "ep_filters.json").read_text("utf-8", "replace"))
    print("EP filters keys/type:", type(f).__name__, (list(f.keys())[:10] if isinstance(f, dict) else len(f)))
except Exception as e:
    print("ep_filters ERR", e)

print("\n##### search scripts mentioning linkedin")
for p in Path(r"E:\JobScraper\research").glob("*.py"):
    t = p.read_text("utf-8", "replace")
    if "linkedin" in t.lower():
        for line in t.splitlines():
            if "linkedin" in line.lower() or "chiletrabajos" in line.lower() or "seeMore" in line:
                print(p.name, "::", line.strip()[:220])
