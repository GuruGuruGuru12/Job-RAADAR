"""Sonda de solo lectura sobre una copia de freeapi.db (FreeLLMAPI desktop)."""
import sqlite3
import sys

c = sqlite3.connect(sys.argv[1])
tables = [r[0] for r in c.execute("select name from sqlite_master where type='table' order by name")]
print("tablas:", tables)
for t in tables:
    if any(k in t.lower() for k in ("key", "token", "setting", "config", "model", "provider")):
        cols = [r[1] for r in c.execute(f"pragma table_info({t})")]
        n = c.execute(f"select count(*) from {t}").fetchone()[0]
        print(f"- {t} ({n} filas): {cols}")
        if "key" in t.lower():
            for row in c.execute(f"select * from {t} limit 5"):
                masked = []
                for v in row:
                    s = str(v)
                    if len(s) > 18 and any(ch.isdigit() for ch in s) and "-" in s:
                        s = s[:16] + "..." + f"(len={len(s)})"
                    masked.append(s[:80])
                print("   ", masked)
