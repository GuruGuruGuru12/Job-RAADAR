"""Inserta un perfil de CV de prueba en la base indicada (para probar la GUI)."""
import sqlite3
import sys
from pathlib import Path

db_path = Path(sys.argv[1] if len(sys.argv) > 1 else "research/smoke.db")
cv_path = Path(sys.argv[2] if len(sys.argv) > 2 else "research/cv_sample.md").resolve()
text = cv_path.read_text(encoding="utf-8")
conn = sqlite3.connect(str(db_path))
cur = conn.cursor()
# Un solo perfil de prueba: limpia perfiles previos con el mismo nombre.
cur.execute("DELETE FROM cv_profiles WHERE name = ?", ("CV Prueba GUI",))
cur.execute(
    "INSERT INTO cv_profiles (name, file_path, format, extracted_text, updated_at) VALUES (?, ?, ?, ?, ?)",
    ("CV Prueba GUI", str(cv_path), "md", text, "2026-12-20T12:00:00"),
)
conn.commit()
print("perfil insertado id=", cur.lastrowid, "path=", cv_path)
conn.close()
