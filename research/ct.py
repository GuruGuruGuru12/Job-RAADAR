import sys
from bs4 import BeautifulSoup
from pathlib import Path

D = Path(r"E:\JobScraper\research\html")
name = sys.argv[1]
sel = sys.argv[2] if len(sys.argv) > 2 else "article"
n = int(sys.argv[3]) if len(sys.argv) > 3 else 3
maxlen = int(sys.argv[4]) if len(sys.argv) > 4 else 2500
s = BeautifulSoup((D / name).read_bytes(), "lxml")
print("TITLE", s.title.string if s.title else None)
els = s.select(sel)
print(f"SELECTOR {sel!r} -> {len(els)} elements")
for a in els[:n]:
    print("-" * 50)
    print(str(a)[:maxlen])
for sc in s.select('script[type="application/ld+json"]')[:2]:
    print("LD:", (sc.string or "")[:600])
