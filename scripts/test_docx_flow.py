"""R3-03: synthetic OOXML from an independent writer, via the offline CLI."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import uuid

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn


def uid():
    return str(uuid.uuid4())


exe = Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    db = root / "db"

    def run(*args, data=None):
        result = subprocess.check_output(
            [exe, db, *args], input=json.dumps(data).encode(), timeout=30
        )
        return json.loads(result) if result else None

    book, doc = uid(), uid()
    run("run", data={"request": uid(), "command": {"op": "apply", "change": {
        "op": "create", "id": book, "book": book,
        "title": "Office", "content": {"kind": "book"},
    }}})
    original = root / "flow.docx"
    word = Document()
    title = word.add_paragraph("向量")
    title.add_run("空间").bold = True
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    table = word.add_table(rows=2, cols=3)
    cell = table.cell(0, 0).merge(table.cell(0, 1))
    cell.text = "点积"
    cell.add_paragraph("例题")
    table.cell(0, 2).text = "a\tb\nc"
    table.cell(1, 2).text = "终点"
    # Revision wrappers exercise hidden content nested around an entire paragraph.
    for change, text in [("del", "hidden_deleted"), ("moveFrom", "hidden_moved")]:
        paragraph = word.add_paragraph(text)
        wrapper = OxmlElement(f"w:{change}")
        wrapper.set(qn("w:id"), str(len(word.paragraphs)))
        wrapper.set(qn("w:author"), "fixture")
        paragraph._p.addprevious(wrapper)
        wrapper.append(paragraph._p)
    word.add_paragraph("<正文 & 练习>")
    word.save(original)

    digest = hashlib.sha256(original.read_bytes()).digest()
    run("import", uid(), doc, book, original.name, original)
    run("extract", doc)
    parts = run("query", data={"op": "parts", "id": doc})
    assert [p["text"] for p in parts] == [
        "向量空间", "点积", "例题", "a\tb\nc", "", "", "终点", "", "", "<正文 & 练习>"
    ], parts
    assert [p["part"] for p in parts] == list(range(10))
    layout = [p["metadata"] for p in parts]
    assert all(m["layout"] == "docx.flow.v1" for m in layout)
    assert layout[0]["align"] == "center" and layout[0]["cell"] is None
    assert layout[0]["runs"] == [{"start": 6, "end": 12, "bold": True, "italic": False}]
    assert layout[1]["cell"] == layout[2]["cell"] == {
        "table": 0, "row": 0, "column": 0, "span": 2,
    }
    assert layout[3]["cell"]["column"] == 2
    assert layout[6]["cell"] == {"table": 0, "row": 1, "column": 2, "span": 1}
    assert layout[7]["hidden"] and layout[8]["hidden"]
    assert layout[9]["cell"] is None
    for term in ("hidden_deleted", "hidden_moved"):
        assert not run("query", data={"op": "search", "text": term})
    run("extract", doc)
    assert run("query", data={"op": "parts", "id": doc}) == parts
    copy = root / "export.docx"
    run("export", doc, copy)
    assert hashlib.sha256(copy.read_bytes()).digest() == digest
    print("PASS R3-03: DOCX flow layout, re-extraction and original SHA-256")
