import re
import sys
from pathlib import Path

base = Path(r"E:\JobScraper\research\html")
pat = sys.argv[1]
for n in sys.argv[2:]:
    t = (base / n).read_text("utf-8", errors="replace")
    print("=" * 25, n, len(t))
    seen = set()
    for m in re.finditer(pat, t):
        s = max(0, m.start() - 80)
        e = min(len(t), m.end() + 140)
        snip = t[s:e].replace("\n", " ")
        key = snip[60:160]
        if key in seen:
            continue
        seen.add(key)
        print("  ...", snip[:260])
        if len(seen) >= 25:
            break
