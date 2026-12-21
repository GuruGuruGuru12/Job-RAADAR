# -*- coding: utf-8 -*-
import json
from pathlib import Path

H = Path(r"E:\JobScraper\research\html")

def load(name):
    return json.loads((H / name).read_text("utf-8", "replace"))

def s(v, n=400):
    if isinstance(v, str):
        return v[:n].replace("\n", " ")
    return json.dumps(v, ensure_ascii=False)[:n]

# Trabajando list
j = load("trabajando_flow_json1.json")
print("TRAB list keys:", list(j.keys()))
o = j["ofertas"][0]
print("TRAB oferta keys:", list(o.keys()))
for k, v in o.items():
    print(f"  {k}: {s(v, 240)}")

j2 = load("trabajando_flow_json2.json")
print("\nTRAB detail keys:", list(j2.keys()))
for k, v in j2.items():
    print(f"  {k}: {s(v, 260)}")

# BNE
j = load("bne_search_programador.json")
print("\nBNE keys:", list(j.keys()), "totalElements", j.get("totalElements"), "len content", len(j.get("content", [])))
c = j["content"][0]
print("BNE item keys:", list(c.keys()))
for k, v in c.items():
    print(f"  {k}: {s(v, 200)}")

# Empleos Públicos
j = load("ep_api2.json")
print("\nEP keys:", list(j.keys()), "total", j.get("total"), "len", len(j.get("data", [])))
print("EP item:", json.dumps(j["data"][0], ensure_ascii=False)[:1200])

# Laborum list
j = load("laborum_flow_8.json")
print("\nLAB keys:", list(j.keys()), "total", j.get("total"), "n", len(j.get("content", [])))
c = j["content"][0]
print("LAB item keys:", list(c.keys()))
for k in ["id", "titulo", "empresa", "localizacion", "modalidadTrabajo", "tipoTrabajo", "fechaPublicacion", "fechaHoraPublicacion", "detalle", "salarioObligatorio", "confidencial"]:
    print(f"  {k}: {s(c.get(k), 300)}")

# Laborum detail
j = load("laborum_flow_11.json")
print("\nLAB detail keys:", list(j.keys()))
av = j.get("aviso", {})
print("LAB aviso keys:", list(av.keys()))
for k in ["id", "titulo", "empresa", "localizacion", "modalidadTrabajo", "tipoTrabajo", "fechaPublicacion", "fechaHoraPublicacion", "seoFriendlyUrl", "descripcion", "requisitos"]:
    print(f"  {k}: {s(av.get(k), 300)}")
