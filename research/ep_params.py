import re
from pathlib import Path

base = Path(r"E:\JobScraper\research\html")
t = (base / "ep_js_home.html").read_text("utf-8", errors="replace")
for m in re.finditer(r"params\.append\(", t):
    print(t[m.start():m.start() + 90].replace("\n", " "))
print("-----")
i = t.find("function fetch")
print(t[i:i + 300] if i >= 0 else "no fetch fn")
for m in re.finditer(r"apiConvocatorias\.ashx[^'\"]*", t):
    print("URL:", t[max(0, m.start() - 60):m.end() + 80].replace("\n", " "))
