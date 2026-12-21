"""Inspecciona un .docx: lista parrafos con estilo y texto (para verificar preservacion)."""
import re
import sys
import zipfile

path = sys.argv[1]
with zipfile.ZipFile(path) as z:
    print("entradas zip:", z.namelist())
    xml = z.read("word/document.xml").decode("utf-8")
paras = re.findall(r"<w:p[ >].*?</w:p>", xml)
print("parrafos:", len(paras))
for i, p in enumerate(paras):
    m = re.search(r'<w:pStyle w:val="([^"]+)"', p)
    style = m.group(1) if m else "Normal"
    text = "".join(re.findall(r"<w:t[^>]*>([^<]*)</w:t>", p))
    runs = len(re.findall(r"<w:r[ >]", p))
    print(f"{i:2d} [{style:8s}] runs={runs} | {text}")
