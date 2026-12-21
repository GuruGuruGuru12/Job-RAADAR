import re
import sys
from pathlib import Path

base = Path(r"E:\JobScraper\research\html")
name, pat = sys.argv[1], sys.argv[2]
ctx = int(sys.argv[3]) if len(sys.argv) > 3 else 160
maxn = int(sys.argv[4]) if len(sys.argv) > 4 else 12
t = (base / name).read_text("utf-8", errors="replace")
seen = set()
n = 0
for m in re.finditer(pat, t):
    s = t[max(0, m.start() - ctx):m.end() + ctx].replace("\n", " ")
    k = m.group(0)[:80] + s[:60]
    if k in seen:
        continue
    seen.add(k)
    print("  ~", s[: 2 * ctx + 100])
    n += 1
    if n >= maxn:
        break
print("total matches:", len(list(re.finditer(pat, t))))
