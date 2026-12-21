# -*- coding: utf-8 -*-
import json
from pathlib import Path
from bs4 import BeautifulSoup

H = Path(r"E:\JobScraper\research\html")

def show(label, s, n=1800):
    print(f"\n===== {label} =====")
    print((s if isinstance(s, str) else str(s))[:n])

# ---------- Chiletrabajos detail: .detalle (job-item) ----------
s = BeautifulSoup((H / "chiletrabajos_detail.html").read_text("utf-8", "replace"), "lxml")
det = s.select_one("#detalle-oferta .detalle") or s.select_one(".job-item.detalle")
if det:
    # strip scripts
    for t in det.select("script, style"):
        t.decompose()
    show("CHT .detalle", str(det)[:4500], 4500)
    show("CHT .detalle TEXT", det.get_text("\n", strip=True)[:1500], 1500)
else:
    print("NO .detalle")
    for el in s.select(".detalle"):
        print("found .detalle classes:", el.get("class"), len(str(el)))
        for t in el.select("script, style"):
            t.decompose()
        show("CHT .detalle", str(el)[:3500], 3500)
        break

# ---------- LinkedIn list ----------
raw = (H / "linkedin_api.html").read_text("utf-8", "replace")
s = BeautifulSoup(raw, "lxml")
cards = s.select("li div.base-card") or s.select("div.base-card")
print("\nLinkedIn cards:", len(cards))
if cards:
    show("LI first card", str(cards[0]), 2600)

# ---------- LinkedIn detail ----------
s = BeautifulSoup((H / "linkedin_detail.html").read_text("utf-8", "replace"), "lxml")
print("\nLI detail title:", s.title.string if s.title else None)
for sel in ["div.description__text", "section.show-more-less-html", ".show-more-less-html__markup", "h2.topcard__title", ".topcard__flavor", ".topcard__flavor--bullet", ".topcard__flavor--metadata", "time"]:
    els = s.select(sel)
    print("LI sel", sel, len(els), [e.get_text(" ", strip=True)[:100] for e in els[:3]])
show("LI detail top", str(s.select_one(".top-card-layout") or s.select_one(".topcard") or "")[:1500], 1500)
