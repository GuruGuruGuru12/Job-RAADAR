# -*- coding: utf-8 -*-
import json, re
from pathlib import Path
from bs4 import BeautifulSoup

H = Path(r"E:\JobScraper\research\html")

def show(label, s, n=1500):
    print(f"\n===== {label} =====")
    print(s[:n] if isinstance(s, str) else s)

# ---------- Computrabajo search ----------
s = BeautifulSoup((H / "computrabajo_search.html").read_text("utf-8", "replace"), "lxml")
arts = s.select("article.box_offer")
print("Computrabajo articles:", len(arts))
if arts:
    a = arts[0]
    print("ATTRS:", a.attrs)
    show("CT article html", str(a), 3800)

# ---------- Computrabajo detail ----------
s = BeautifulSoup((H / "computrabajo_detail.html").read_text("utf-8", "replace"), "lxml")
print("\nComputrabajo detail title:", s.title.string if s.title else None)
d = s.select_one("div[div-link='oferta']") or s.select_one("div.box_detail") or s.select_one("main")
if d:
    show("CT detail html", str(d), 4500)

# ---------- Chiletrabajos search ----------
s = BeautifulSoup((H / "chiletrabajos_search.html").read_text("utf-8", "replace"), "lxml")
cards = s.select("div.col-sm-12.px-0[onclick]")
print("\nChiletrabajos cards:", len(cards))
if cards:
    show("CHT card html", str(cards[0]), 2500)
    for i, c in enumerate(cards[:3]):
        print("CARD", i, "onclick=", c.get("onclick"))

# ---------- Chiletrabajos detail ----------
s = BeautifulSoup((H / "chiletrabajos_detail.html").read_text("utf-8", "replace"), "lxml")
print("\nChiletrabajos detail title:", s.title.string if s.title else None)
d = s.select_one("#detalle-oferta") or s.select_one(".job-item.detalle")
if d:
    show("CHT detail html", str(d), 5000)
