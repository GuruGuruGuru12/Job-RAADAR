"""Sonda 2: busca la 'unified key' y settings del dashboard en la copia de freeapi.db."""
import sqlite3
import sys

c = sqlite3.connect(sys.argv[1])
for t in ("users", "settings"):
    cols = [r[1] for r in c.execute(f"pragma table_info({t})")]
    print(f"== {t}: {cols}")
    for row in c.execute(f"select * from {t}"):
        masked = []
        for v in row:
            s = str(v)
            if len(s) > 12:
                s = s[:8] + "..." + f"(len={len(s)})"
            masked.append(s[:60])
        print("   ", masked)
