"""Print HTML of the largest/lowest-level text container(s) for a detail page."""
import sys
from pathlib import Path
from bs4 import BeautifulSoup

base = Path(r"E:\JobScraper\research\html")
name, selector = sys.argv[1], sys.argv[2]
maxlen = int(sys.argv[3]) if len(sys.argv) > 3 else 3000
idx = int(sys.argv[4]) if len(sys.argv) > 4 else 0
s = BeautifulSoup((base / name).read_text("utf-8", errors="replace"), "lxml")
els = s.select(selector)
print("count", len(els))
if els:
    print(str(els[idx])[:maxlen])
