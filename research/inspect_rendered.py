import re
import sys
from pathlib import Path
from bs4 import BeautifulSoup

base = Path(r"E:\JobScraper\research\html")
name = sys.argv[1]
t = (base / name).read_text("utf-8", errors="replace")
s = BeautifulSoup(t, "lxml")
print("title:", s.title.string if s.title else None)
print("text[:600]:", s.get_text(" ", strip=True)[:600])
links = {}
for a in s.find_all("a", href=True):
    h = a["href"]
    if re.search(r"empleo|oferta|trabajo|aviso|job|vacante", h):
        links.setdefault(h[:120], a.get_text(" ", strip=True)[:70])
print("job-ish links:", len(links))
for h, txt in list(links.items())[:25]:
    print("  ", h, "|", txt)
for sc in s.select('script[type="application/ld+json"]')[:3]:
    print("LD:", (sc.string or "")[:500])
