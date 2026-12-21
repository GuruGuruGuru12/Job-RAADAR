import json
import sys
from pathlib import Path

import requests

d = json.loads(Path(r"E:\JobScraper\research\html\bne_pw_xhr9.json").read_text(encoding="utf-8"))
print("totalElements:", d.get("totalElements"), "totalPages:", d.get("totalPages"))
c = d["content"][0]
print("KEYS:", list(c.keys()))
print(json.dumps(c, ensure_ascii=False, indent=1)[:2200])

H = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Accept": "application/json"}
base = "https://bne.gob.cl/api/ofertas/busqueda?page=0&size=3"
for extra in ["", "&textoBusqueda=programador", "&q=programador", "&palabraClave=programador", "&busqueda=programador", "&filtro=programador", "&titulo=programador", "&descripcion=programador"]:
    try:
        r = requests.get(base + extra, headers=H, timeout=20)
        j = r.json()
        print(f"{extra or '(base)':35s} -> {r.status_code} total={j.get('totalElements')} first={(j.get('content') or [{}])[0].get('tituloOferta') or (j.get('content') or [{}])[0].get('cargo')}")
    except Exception as e:
        print(extra, "ERR", str(e)[:80])
