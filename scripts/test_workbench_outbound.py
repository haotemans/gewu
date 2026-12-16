#!/usr/bin/env python3
"""Real local workbench HTTP boundary, disposable fixtures, no provider keys.

Run serially on the same fixed port as the other workbench smoke tests.
"""
from pathlib import Path
import sqlite3
import sys
import tempfile

from test_workbench_layout import CLIENT, credentials, expect, fresh, profile, workbench


def verify(binary, root):
    db = root / "isolated.sqlite"
    env = profile(root / "profile")
    env.update(GEWU_PROVIDER="deepseek", GEWU_MODEL="fixture")
    book, note, second, other, outside = (fresh() for _ in range(5))

    def counts():
        with sqlite3.connect(db.as_uri() + "?mode=ro", uri=True) as con:
            return con.execute("SELECT count(*) FROM jobs").fetchone()[0]

    with workbench(binary, db, env) as session:
        h = credentials(session)

        def apply(**change):
            return expect("run", dict(request=fresh(), command=dict(op="apply", change=change)), h)

        for key, scope in ((book, book), (note, book), (second, book), (other, other), (outside, other)):
            content = dict(kind="book") if key == scope else dict(kind="note", text="原始笔记 " + key)
            apply(op="create", id=key, book=scope, title="fixture", content=content)

        def query(*ids, **kwargs):
            return dict(book=book, prompt="复习", context=dict(
                sources=[dict(id=key, rev=1) for key in ids]), **kwargs)

        expect("preview", query(note), CLIENT, 412)
        expect("preview", query(note, outside), h, 409)
        expect("preview", query(note, second, topic="test"), h, 409)
        short = query(note, topic="test")
        short["context"]["sources"][0]["quote"] = "原始"
        expect("preview", short, h, 409)
        practice = expect("preview", query(note, topic="test"), h)
        assert practice["payload"]["note"] == "原始笔记 " + note
        assert practice["payload"]["progress"] is None
        shown = expect("preview", query(note, second), h)
        assert shown["provider"] == "deepseek" and shown["model"] == "fixture"
        assert shown["endpoint"] == "https://api.deepseek.com/chat/completions"
        assert [s["id"] for s in shown["payload"]["evidence"]["sources"]] == [note, second]
        confirm = dict(request=shown["request"], allow_cloud=True)
        expect("ask", confirm, CLIENT, 412)
        expect("ask", dict(confirm, prompt="replaced"), h, 409)
        expect("ask", dict(confirm, provider="openai"), h, 409)
        expect("ask", dict(confirm, allow_cloud=False), h, 409)
        expect("ask", dict(confirm, request=fresh()), h, 409)
        assert counts() == 0
        apply(op="edit", id=note, rev=1, text="已修改")
        expect("ask", confirm, h, 409)
        expect("ask", confirm, h, 409)
        assert counts() == 0
        prior = expect("preview", query(second), h)
        size = prior["request_bytes"]
        assert 0 < size < prior["max_request_bytes"] == 1024 * 1024

    with workbench(binary, db, env) as session:
        expect("ask", dict(request=prior["request"], allow_cloud=True), credentials(session), 409)
        assert counts() == 0

    # Only the local host controls the wire budget. A client cannot raise it.
    for limit in (str(size), str(size - 1), "0", "invalid", "1048577"):
        env["GEWU_MAX_REQUEST_BYTES"] = limit
        with workbench(binary, db, env) as session:
            h = credentials(session)
            if limit == str(size):
                preview = expect("preview", query(second), h)
                assert preview["request_bytes"] == preview["max_request_bytes"] == size
            else:
                expect("preview", query(second, max_request_bytes=2**30), h, 409)
            assert counts() == 0


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        verify(Path(sys.argv[1]).resolve(), Path(tmp))
    print("PASS: local preview, multi-source scope, full-note practice, tampering, stale version, restart, request budget")
