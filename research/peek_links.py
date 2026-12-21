import sys
from collections import Counter
from pathlib import Path
from urllib.parse import urlparse
from bs4 import BeautifulSoup

base = Path(r"E:\JobScraper\research\html")
name = sys.argv[1]
s = BeautifulSoup((base / name).read_text("utf-8", errors="replace"), "lxml")
hrefs = [a.get("href") for a in s.find_all("a", href=True)]
c = Counter()
sample = {}
for h in hrefs:
    p = urlparse(h).path
    parts = [x for x in p.split("/") if x]
    key = "/" + (parts[0] if parts else "") + ("/" + parts[1][:20] if len(parts) > 1 else "")
    c[key] += 1
    sample.setdefault(key, (h, ""))
for k, n in c.most_common(25):
    print(n, k, "->", sample[k][0][:120])
print("--- text search")
for kw in ("programador", "Programador", "Ofertas", "ofertas"):
    i = s.get_text(" ", strip=True).find(kw)
    print(kw, i)
