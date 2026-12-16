#!/usr/bin/env python3
"""Actual Workbench crash and concurrent-edit recovery on a disposable SQLite DB."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

from test_workbench_layout import cli, credentials, expect, fresh, profile, workbench


def verify(args, root):
    env = profile(root / "profile")
    db = root / "workspace.sqlite"
    book, doc, slot = (fresh() for _ in range(3))

    def apply(**change):
        return cli(args.engine, db, env, "run", payload={
            "request": fresh(), "command": {"op": "apply", "change": change},
        })

    def read(headers, note_id):
        return expect("query", dict(op="get", id=note_id), headers)["content"]["text"]

    original, recovered, external = "原始笔记", "崩溃前草稿 😀\n\n第二段", "另一窗口的正文"
    for note_id, content in [(book, {"kind": "book"}), (doc, {"kind": "note", "text": original})]:
        apply(op="create", id=note_id, book=book, title="版本保护", content=content)

    save = dict(op="put", slot=slot, generation=2, doc=doc, rev=1, text=recovered)
    with workbench(args.workbench, db, env, abrupt=True) as session:
        headers = credentials(session)
        assert expect("checkpoint", save, headers) == {"generation": 2}
        assert expect("checkpoint", save, headers) == {"generation": 2}  # lost acknowledgement
        expect("checkpoint", {**save, "text": "same generation, different text"}, headers, 409)
        expect("checkpoint", {**save, "generation": 1}, headers, 409)
        assert read(headers, doc) == original
        # The helper kills this child rather than sending a graceful shutdown.

    with workbench(args.workbench, db, env) as second_session:
        assert second_session != session
        headers = credentials(second_session)
        expect("checkpoint", {"op": "list"}, credentials(session), 412)
        drafts = expect("checkpoint", {"op": "list"}, headers)
        assert len(drafts) == 1
        assert (drafts[0]["doc"], drafts[0]["rev"], drafts[0]["generation"]) == (doc, 1, 2)
        assert read(headers, doc) == original
        apply(op="edit", id=doc, rev=1, text=external)
        publish = dict(op="publish", slot=slot, generation=2, copy=False, book=book)
        expect("checkpoint", publish, headers, 409)
        assert expect("checkpoint", {"op": "list"}, headers) == drafts
        assert read(headers, doc) == external
        copy = {**publish, "copy": True}
        restored = expect("checkpoint", copy, headers)
        assert restored["id"] != doc and restored["book"] == book
        assert read(headers, restored["id"]) == recovered
        expect("checkpoint", copy, headers, 409)  # no duplicate copy
        assert expect("checkpoint", {"op": "list"}, headers) == []

    with workbench(args.workbench, db, env) as third_session:
        headers = credentials(third_session)
        assert read(headers, doc) == external and read(headers, restored["id"]) == recovered
        assert expect("checkpoint", {"op": "list"}, headers) == []
    print("PASS crash recovery: acknowledged draft, restart, stale-write rejection, one separate copy")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbench", type=lambda p: Path(p).resolve(strict=True))
    parser.add_argument("engine", type=lambda p: Path(p).resolve(strict=True))
    with TemporaryDirectory(prefix="gewu-crash-recovery-") as folder:
        verify(parser.parse_args(), Path(folder))
