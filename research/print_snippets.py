"""Print HTML of selected containers, truncated."""
import sys
from pathlib import Path
from bs4 import BeautifulSoup

base = Path(r"E:\JobScraper\research\html")
name, selector = sys.argv[1], sys.argv[2]
maxlen = int(sys.argv[3]) if len(sys.argv) > 3 else 3000
maxn = int(sys.argv[4]) if len(sys.argv) > 4 else 3
s = BeautifulSoup((base / name).read_text("utf-8", errors="replace"), "lxml")
els = s.select(selector)
print("count", len(els))
for i, e in enumerate(els[:maxn]):
    txt = e.get_text(" ", strip=True)
    print(f"--- [{i}] len={len(txt)} class={e.get('class')} id={e.get('id')} preview={txt[:120]!r}")
    print(str(e)[:maxlen])
