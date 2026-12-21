import re
import sys
from pathlib import Path

base = Path(r"E:\JobScraper\research\html")

for n in sys.argv[1:]:
    t = (base / n).read_text("utf-8", errors="replace")
    print("=" * 25, n, len(t))
    print("next_data:", "__NEXT_DATA__" in t, "| nuxt:", "__NUXT__" in t, "| apollo:", "__APOLLO" in t, "| ng:", "ng-version" in t or "ng-app" in t)
    urls = set(re.findall(r'https?://[a-zA-Z0-9_./-]+(?:api|graphql|search|buscar|empleo|trabajo|offer|job)[a-zA-Z0-9_./?=&%-]*', t))
    for u in list(urls)[:20]:
        print("   url:", u[:150])
    srcs = re.findall(r'<script[^>]+src=["\']([^"\']+)', t)
    print("   scripts:", srcs[:15])
    # forms
    for m in re.finditer(r"<form[^>]*>", t):
        print("   formtag:", m.group(0)[:200])
    for m in re.finditer(r"<(?:input|select)[^>]*name=[\"'][^\"']+[\"'][^>]*>", t):
        s = m.group(0)
        if "hidden" not in s or "__VIEWSTATE" in s:
            print("   input:", s[:200])
