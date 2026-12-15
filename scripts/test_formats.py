"""Additional format checks using independent OOXML writers and Tesseract."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import uuid

exe = Path(sys.argv[1]).resolve()
book = str(uuid.uuid4())


def run(*args, data=None):
    raw = subprocess.check_output([exe, db, *args], input=json.dumps(data).encode(), timeout=40)
    return json.loads(raw) if raw else None


def inspect(path, needle, ocr=False):
    uid = str(uuid.uuid4())
    run("import", str(uuid.uuid4()), uid, book, path.name, path)
    if ocr:
        run("ocr", uid, "eng")
    else:
        run("extract", uid)
    parts = run("query", data=dict(op="parts", id=uid))
    assert any(needle in p["text"] for p in parts), parts
    output = path.with_name("export-"+path.name)
    run("export", uid, output)
    assert path.read_bytes() == output.read_bytes()
    print("PASS", path.suffix, "content and byte-identical original")


with tempfile.TemporaryDirectory() as temp:
    directory = Path(temp)
    db = directory/"db"
    run("run",data=dict(request=str(uuid.uuid4()), command=dict(op="apply",
        change=dict(op="create",id=book,book=book,title="Formats",content=dict(kind="book")))))
    try:
        from docx import Document
        from openpyxl import Workbook
        from pptx import Presentation
    except ImportError:
        print("SKIP independent OOXML writers require python-docx, openpyxl, python-pptx")
    else:
        word = Document()
        word.add_paragraph("向量").add_run("空间").bold = True
        word.save(directory/"sample.docx")
        inspect(directory/"sample.docx", "向量空间")
        sheet = Workbook()
        sheet.active["D12"] = "线性代数"
        sheet.save(directory/"sample.xlsx")
        inspect(directory/"sample.xlsx", "D12=线性代数")
        slides = Presentation()
        slides.slides.add_slide(slides.slide_layouts[0]).shapes.title.text = "高等数学"
        slides.save(directory/"sample.pptx")
        inspect(directory/"sample.pptx", "高等数学")
    if shutil.which("tesseract") and shutil.which("ffmpeg"):
        file = directory/"scan.png"
        subprocess.run(["ffmpeg","-loglevel","error","-f","lavfi","-i","color=white:s=1000x220",
                        "-vf","drawtext=text=CALCULUS:fontcolor=black:fontsize=74:x=50:y=60",
                        "-frames:v","1","-threads","1",file],check=True)
        inspect(file, "CALCULUS", ocr=True)
