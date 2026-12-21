import requests, sys, os, json
from pathlib import Path
OUT = Path(r"E:\JobScraper\research\html")
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
H = {"User-Agent": UA, "Accept-Language": "es-CL,es;q=0.9,en;q=0.8", "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"}
targets = {
 "computrabajo_home": "https://cl.computrabajo.com/",
 "computrabajo_search": "https://cl.computrabajo.com/trabajo-de-programador",
 "chiletrabajos_home": "https://www.chiletrabajos.cl/",
 "laborum_home": "https://www.laborum.cl/",
 "bumeran_home": "https://www.bumeran.cl/",
 "trabajando_home": "https://www.trabajando.cl/",
 "getonbrd_home": "https://www.getonbrd.com/",
 "getonbrd_api": "https://www.getonbrd.com/api/v0/jobs?query=programador&per_page=5",
 "bne_home": "https://www.bne.cl/",
 "empleospublicos_home": "https://www.empleospublicos.cl/",
 "indeed_search": "https://cl.indeed.com/jobs?q=programador&l=Chile",
 "linkedin_api": "https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=programador&location=Chile&start=0",
}
for name, url in targets.items():
    try:
        r = requests.get(url, headers=H, timeout=20, allow_redirects=True)
        ct = r.headers.get("content-type","")
        ext = "json" if "json" in ct else "html"
        p = OUT / f"{name}.{ext}"
        p.write_bytes(r.content)
        print(f"{name}: {r.status_code} len={len(r.content)} final={r.url[:90]} ct={ct[:40]}")
    except Exception as e:
        print(f"{name}: ERR {type(e).__name__}: {str(e)[:100]}")
