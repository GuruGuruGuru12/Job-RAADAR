# -*- coding: utf-8 -*-
from pathlib import Path
from bs4 import BeautifulSoup

H = Path(r"E:\JobScraper\research\html")
s = BeautifulSoup((H / "ep_detail.html").read_text("utf-8", "replace"), "lxml")
for t in s.select("script, style"):
    t.decompose()
for i, m in enumerate(s.select("section.detail-template__module")):
    head = m.select_one(".detail-template__module-head")
    txt = " ".join(m.get_text(" ", strip=True).split())
    print(i, "HEAD:", head.get_text(" ", strip=True)[:60] if head else None, "| len", len(txt))
    print("   ", txt[:220])
