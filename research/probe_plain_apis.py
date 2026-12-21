import json
import requests
from bs4 import BeautifulSoup

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
H = {"User-Agent": UA, "Accept-Language": "es-CL,es;q=0.9,en;q=0.8"}

print("== Trabajando API via plain requests")
for u in ["https://www.trabajando.cl/api/searchjob?palabraClave=programador&pagina=1&orden=RANKING&tipoOrden=DESC",
          "https://www.trabajando.cl/api/ofertas/6162927"]:
    try:
        r = requests.get(u, headers={**H, "Accept": "application/json"}, timeout=20)
        print(r.status_code, len(r.content), r.headers.get("content-type"), r.text[:120].replace("\n", " "))
    except Exception as e:
        print("ERR", e)

print("== Computrabajo detail")
r = requests.get("https://cl.computrabajo.com/ofertas-de-trabajo/oferta-de-trabajo-de-analista-programador-en-santiago-centro-BE0FA6D657DFB71F61373E686DCF3405", headers=H, timeout=25)
print(r.status_code, len(r.content), r.url)
Path = __import__("pathlib").Path
Path(r"E:\JobScraper\research\html\computrabajo_detail.html").write_bytes(r.content)
s = BeautifulSoup(r.content, "lxml")
print("title:", s.title.string if s.title else None)
for sel in ["div.box_detail", "div[class*=description]", "div[data-company-offerdescription]", "section", "main"]:
    els = s.select(sel)
    print(" ", sel, len(els), [e.get("class") for e in els[:3]])
txt = s.get_text(" ", strip=True)
i = txt.find("Descripción")
print("desc idx", i, txt[i:i + 500] if i >= 0 else txt[:400])

print("== Chiletrabajos detail")
r = requests.get("https://www.chiletrabajos.cl/trabajo/analista-programador-nodejs-react-huechuraba-3941866", headers=H, timeout=25)
print(r.status_code, len(r.content), r.url)
Path(r"E:\JobScraper\research\html\chiletrabajos_detail.html").write_bytes(r.content)
s = BeautifulSoup(r.content, "lxml")
print("title:", s.title.string if s.title else None)
for sc in s.select('script[type="application/ld+json"]')[:4]:
    print("LD:", (sc.string or "")[:700])
