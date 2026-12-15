"""Offline PDF reader round trip. Each CLI call reopens the database."""
import base64
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from uuid import uuid4

from test_pdf_citation import make_pdf, QUOTE


def fresh():
    return str(uuid4())


def check(executable, root):
    file = root / "lecture.pdf"
    make_pdf(file)
    db = root / "workspace.sqlite"

    def run(*args, payload=None, reject=False):
        result = subprocess.run([executable, db, *args], input=json.dumps(payload),
                                text=True, capture_output=True, timeout=30)
        if reject:
            assert result.returncode and not result.stdout, result
            return
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout)

    def apply(**change):
        return run("run", payload=dict(request=fresh(), command=dict(op="apply", change=change)))

    book, note, source, link = [fresh() for _ in range(4)]
    formula = r"$$f'(x)=\lim_{h\to0}\frac{f(x+h)-f(x)}{h}$$"
    apply(op="create", id=book, book=book, title="Math", content=dict(kind="book"))
    apply(op="create", id=note, book=book, title="Limits", content=dict(kind="note", text=formula))
    run("import", fresh(), source, book, "lecture.pdf", file)
    first, second = [run("pdf-page", source, str(i)) for i in (0, 1)]
    assert first["pages"] == 2 and first["token"] != second["token"]
    assert base64.b64decode(second["src"].split(",")[1]).startswith(b"\x89PNG")
    run("pdf-page", source, "2", reject=True)
    pick = dict(request=link, source=source, index=1, token=second["token"],
                first=0, last=len(second["words"])-1, note=note, rev=1)
    run("cite-range", payload={**pick, "token": first["token"]}, reject=True)
    run("cite-range", payload={**pick, "last": 9000}, reject=True)
    assert run("cite-range", payload=pick)["rev"] == 2
    assert run("cite-range", payload=pick)["rev"] == 2
    run("cite-range", payload={**pick, "request": fresh()}, reject=True)
    citation = dict(op="resolve", link=link)
    target = run("query", payload=citation)
    assert target["page_index"] == 1 and target["quote"] == QUOTE
    assert abs(target["rects"][0]["left"] - 160) < 0.1
    text = run("query", payload=dict(op="get", id=note))["content"]["text"]
    assert text.startswith(formula) and "#page=2" in text
    apply(op="edit", id=note, rev=2, text="## Notes\n"+text)
    for doc in (note, source):
        refs = run("query", payload=dict(op="links", id=doc))
        assert len(refs) == 1 and refs[0]["active"] and refs[0]["page"] == 1
    apply(op="archive", id=source, rev=1, archived=True)
    run("query", payload=citation, reject=True)
    apply(op="archive", id=source, rev=2, archived=False)
    assert run("query", payload=citation) == target
    apply(op="edit", id=note, rev=3, text=formula)
    run("query", payload=citation, reject=True)
    assert not run("query", payload=dict(op="links", id=source))
    print("PASS: PDF page identity, range validation, TeX preservation, replay and backlinks")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        check(Path(sys.argv[1]).resolve(), Path(directory))
