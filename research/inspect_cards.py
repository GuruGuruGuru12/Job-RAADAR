"""Show structure around first job links of a saved HTML page."""
import sys
from pathlib import Path
from bs4 import BeautifulSoup

base = Path(r"E:\JobScraper\research\html")
name, pattern, levels, n = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
maxlen = int(sys.argv[5]) if len(sys.argv) > 5 else 2200
s = BeautifulSoup((base / name).read_text("utf-8", errors="replace"), "lxml")
import re
seen = set()
count = 0
for a in s.find_all("a", href=True):
    if re.search(pattern, a["href"]):
        node = a
        chain = [node.name + "." + ".".join(node.get("class", [])[:3]) for node in [a]]
        for _ in range(levels):
            if node.parent and node.parent.name not in ("body", "html", "[document]"):
                node = node.parent
                chain.append(node.name + "." + ".".join(node.get("class", [])[:3]))
        key = ">".join(chain)
        if key in seen:
            continue
        seen.add(key)
        print("CHAIN:", key)
        print(str(node)[:maxlen])
        print("-" * 60)
        count += 1
        if count >= n:
            break
