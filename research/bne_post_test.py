import json
import requests

H = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
     "Accept": "application/json, text/plain, */*", "Content-Type": "application/json", "Referer": "https://bne.gob.cl/", "Origin": "https://bne.gob.cl"}
r = requests.post("https://bne.gob.cl/api/ofertas/busqueda?page=0&size=3", json={"textoBusqueda": "programador"}, headers=H, timeout=25)
print("POST status", r.status_code, "ct", r.headers.get("content-type"), "len", len(r.content))
print(r.text[:300])
r2 = requests.get("https://bne.gob.cl/ofertas/1609694", headers={"User-Agent": H["User-Agent"]}, timeout=25)
print("DETAIL status", r2.status_code, "len", len(r2.content))
from bs4 import BeautifulSoup
s = BeautifulSoup(r2.content, "lxml")
print("detail title:", s.title.string if s.title else None)
print(s.get_text(" ", strip=True)[:500])
