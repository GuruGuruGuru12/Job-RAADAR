"""Fetch a URL with browser-like headers and save to research/html/<name>.<ext>."""
import json
import sys
from pathlib import Path

import requests

OUT = Path(r"E:\JobScraper\research\html")
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
H = {
    "User-Agent": UA,
    "Accept-Language": "es-CL,es;q=0.9,en;q=0.8",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7",
}

for arg in sys.argv[1:]:
    name, url = arg.split("=", 1)
    try:
        r = requests.get(url, headers=H, timeout=25, allow_redirects=True)
        ct = r.headers.get("content-type", "")
        ext = "json" if "json" in ct else "html"
        (OUT / f"{name}.{ext}").write_bytes(r.content)
        print(f"{name}: {r.status_code} len={len(r.content)} final={r.url[:110]} ct={ct[:40]}")
    except Exception as e:
        print(f"{name}: ERR {type(e).__name__}: {str(e)[:120]}")
