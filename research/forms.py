import sys
from bs4 import BeautifulSoup
from pathlib import Path

D = Path(r"E:\JobScraper\research\html")


def forms(name):
    p = D / name
    if not p.exists():
        print("MISSING", name)
        return
    s = BeautifulSoup(p.read_bytes(), "lxml")
    title = (s.title.string or "").strip()[:80] if s.title else None
    print("=" * 20, name, "title:", title)
    for f in s.find_all("form")[:10]:
        ins = [(i.get("name"), i.get("type"), (i.get("placeholder") or "")[:30]) for i in f.find_all(["input", "select"]) if i.get("name")][:8]
        print("  form", (f.get("action") or "")[:90], f.get("method"), ins)
    # count links containing 'empleo' or 'trabajo'
    links = [a.get("href") for a in s.find_all("a", href=True)]
    print("  links:", len(links), "sample:", [l[:80] for l in links[:8]])


for n in sys.argv[1:] or ["computrabajo_home.html", "chiletrabajos_home.html", "laborum_home.html", "trabajando_home.html", "getonbrd_home.html", "empleospublicos_home.html", "bne_home.html"]:
    forms(n)
