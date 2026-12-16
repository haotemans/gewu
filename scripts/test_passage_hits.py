"""Real CLI + Poppler: identical quotes on two PDF pages remain distinct."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from uuid import uuid4

from test_pdf_citation import make_pdf


def main():
    engine = Path(sys.argv[1]).resolve()
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)

        def call(*args, data=None):
            return json.loads(subprocess.check_output(
                [engine, root / "ws.db", *args], input=json.dumps(data).encode(), timeout=30
            ))

        def run(**command):
            return call("run", data=dict(request=str(uuid4()), command=command))

        book, doc = str(uuid4()), str(uuid4())
        run(op="apply", change=dict(op="create", id=book, book=book,
                                     title="统计", content=dict(kind="book")))
        pdf = root / "paper.pdf"
        make_pdf(pdf, repeated=True)
        call("import", str(uuid4()), doc, book, pdf.name, pdf)
        call("extract", doc)
        query = dict(op="passage_hits", text="Standard error", book=book)
        hits = call("query", data=query)
        assert [h["label"] for h in hits] == ["Page 1", "Page 2"]
        hit = hits[1]
        assert hit["source"] == dict(id=doc, rev=1, part=1, quote="Standard error")
        check = dict(op="check_passage", book=book, source=hit["source"],
                     start=hit["start"], part_sha256=hit["part_sha256"])
        assert call("query", data=check) == {"stale": False}
        run(op="annotate", comment="第二页", **hit["source"])
        annotations = call("query", data=dict(op="annotations", id=doc))
        assert len(annotations) == 1
        assert annotations[0]["part"] == 1 and not annotations[0]["stale"]
        run(op="apply", change=dict(op="archive", id=doc, rev=1, archived=True))
        assert call("query", data=check) == {"stale": True}
        assert call("query", data=query) == []
        print("PASS: CLI extracted PDF, located and annotated page 2, rejected archived hit")


if __name__ == "__main__":
    main()
