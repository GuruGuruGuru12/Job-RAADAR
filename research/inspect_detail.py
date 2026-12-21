"""List large text-bearing containers in a detail page with their tag/class and text preview."""
import sys
from pathlib import Path
from bs4 import BeautifulSoup

base = Path(r"E:\JobScraper\research\html")
name = sys.argv[1]
n = int(sys.argv[2]) if len(sys.argv) > 2 else 14
s = BeautifulSoup((base / name).read_text("utf-8", errors="replace"), "lxml")
rows = []
for el in s.find_all(["div", "section", "article", "main"]):
    txt = el.get_text(" ", strip=True)
    if len(txt) < 250 or len(txt) > 9000:
        continue
    # keep only "leaf-ish" containers: no child container with > 80% of its text
    child_big = any(len(c.get_text(" ", strip=True)) > 0.8 * len(txt) for c in el.find_all(["div", "section", "article"], recursive=False) if c.get_text(" ", strip=True))
    if child_big:
        continue
    rows.append((len(txt), el.name, ".".join(el.get("class", [])[:4]), el.get("id"), txt[:160]))
for r in sorted(rows, reverse=True)[:n]:
    print(r[0], r[1], r[2], r[3])
    print("    ", r[4].replace("\n", " ")[:170])
