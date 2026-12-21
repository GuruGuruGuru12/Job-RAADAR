import json
import requests
from pathlib import Path
from bs4 import BeautifulSoup

H = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Accept": "application/json"}
base = "https://www.empleospublicos.cl/apiConvocatorias.ashx"
for q in ["q=programador", "q=Programador", "q=analista", "q=analista+programador", "q=programaci%C3%B3n", "q=desarrollador", ""]:
    r = requests.get(f"{base}?page=1&pageSize=3&{q}", headers=H, timeout=25)
    try:
        j = r.json()
        print(f"{q or '(none)':28s} total={j.get('total')} first={(j.get('data') or [{}])[0].get('Cargo', '')[:60]}")
    except Exception as e:
        print(q, "ERR", r.status_code, r.text[:100])

r = requests.get(f"{base}?page=1&pageSize=120", headers=H, timeout=30)
j = r.json()
print("pageSize=120 ->", len(j.get("data", [])), "total", j.get("total"))
item = j["data"][0]
print("KEYS:", list(item.keys()))
url = item["url"]
rd = requests.get(url, headers={"User-Agent": H["User-Agent"]}, timeout=25)
print("detail", rd.status_code, len(rd.content), url)
Path(r"E:\JobScraper\research\html\ep_detail.html").write_bytes(rd.content)
s = BeautifulSoup(rd.content, "lxml")
print("title:", s.title.string if s.title else None)
import re
txt = s.get_text(" ", strip=True)
for kw in ("Descripción", "Funciones", "Requisitos", "Convocatoria"):
    idx = txt.find(kw)
    print(kw, idx, txt[idx:idx + 200] if idx >= 0 else "")
# large containers
rows = []
for el in s.find_all(["div", "section", "article", "main", "td"]):
    t = el.get_text(" ", strip=True)
    if 300 < len(t) < 9000:
        child_big = any(len(c.get_text(" ", strip=True)) > 0.8 * len(t) for c in el.find_all(["div", "section", "td"], recursive=False) if c.get_text(" ", strip=True))
        if not child_big:
            rows.append((len(t), el.name, el.get("id"), ".".join(el.get("class", [])[:3]), t[:100]))
for row in sorted(rows, reverse=True)[:10]:
    print(row)
