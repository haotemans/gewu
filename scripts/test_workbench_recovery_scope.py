#!/usr/bin/env python3
"""A crashed Workbench draft must not be silently rerouted to another book.

Uses the actual local HTTP host at 127.0.0.1:8792 and independent CLI writes to
one disposable database. Run serially with other Workbench smoke tests.
"""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

from test_workbench_layout import cli, credentials, expect, fresh, profile, workbench


CASE_ID = "G4-REC-WS02-ARCHIVED-TARGET"


def verify(args, root):
    env = profile(root / "profile")
    db = root / "workspace.sqlite"
    old_book, active_book, doc, slot = (fresh() for _ in range(4))
    original, drafted, newer = "旧笔记的正文", "只应恢复到明确目的地的草稿 🌱", "移动后的新版正文"

    def apply(**change):
        return cli(args.engine, db, env, "run", payload=dict(
            request=fresh(), command=dict(op="apply", change=change),
        ))

    for book, title in [(old_book, "原笔记本"), (active_book, "活跃笔记本")]:
        apply(op="create", id=book, book=book, title=title, content=dict(kind="book"))
    apply(op="create", id=doc, book=old_book, title="标题", content=dict(kind="note", text=original))

    with workbench(args.workbench, db, env, abrupt=True) as session:
        assert expect("checkpoint", dict(op="put", slot=slot, doc=doc, rev=1,
                                        generation=7, text=drafted), credentials(session)) == {"generation": 7}

    # A separate writer moves/edits the source, then closes off the original book.
    assert apply(op="move", id=doc, rev=1, book=active_book)["rev"] == 2
    assert apply(op="edit", id=doc, rev=2, text=newer)["rev"] == 3
    assert apply(op="archive", id=old_book, rev=1, archived=True)["rev"] == 2

    request = dict(op="publish", slot=slot, generation=7)
    with workbench(args.workbench, db, env, abrupt=True) as second:
        assert second != session
        h = credentials(second)
        expect("checkpoint", dict(op="list"), credentials(session), 412)
        drafts = expect("checkpoint", dict(op="list"), h)
        assert len(drafts) == 1
        assert {k: drafts[0][k] for k in ("slot", "doc", "book", "rev", "generation")} == dict(
            slot=slot, doc=doc, book=old_book, rev=1, generation=7,
        )
        before = expect("query", dict(op="timeline"), h)
        expect("checkpoint", {**request, "copy": False, "book": active_book}, h, 409)
        expect("checkpoint", {**request, "copy": True}, h, 409)
        expect("checkpoint", {**request, "copy": True, "book": old_book}, h, 409)
        assert expect("checkpoint", dict(op="list"), h) == drafts
        assert expect("query", dict(op="timeline"), h) == before
        head = expect("query", dict(op="get", id=doc), h)
        assert (head["book"], head["rev"], head["content"]["text"]) == (active_book, 3, newer)
        assert {row["id"] for row in expect("list", dict(book=active_book), h)} == {doc}

    with workbench(args.workbench, db, env) as third:
        h = credentials(third)
        assert expect("checkpoint", dict(op="list"), h) == drafts
        publish = {**request, "copy": True, "book": active_book}
        copied = expect("checkpoint", publish, h)
        assert copied["id"] != doc and copied["book"] == active_book and copied["rev"] == 1
        expect("checkpoint", publish, h, 409)
        assert expect("checkpoint", dict(op="list"), h) == []
        assert {row["id"] for row in expect("list", dict(book=active_book), h)} == {doc, copied["id"]}

    def read(item):
        return cli(args.engine, db, env, "query", payload=dict(op="get", id=item))

    result = read(copied["id"])
    assert read(doc) == head and read(old_book)["archived"]
    assert result["book"] == active_book
    assert result["content"] == dict(kind="note", text=drafted)
    print(f"PASS {CASE_ID}: crash, move/archive, no implicit reroute, one explicit copy, readback")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbench", type=lambda p: Path(p).resolve(strict=True))
    parser.add_argument("engine", type=lambda p: Path(p).resolve(strict=True))
    with TemporaryDirectory(prefix="gewu-recovery-scope-") as folder:
        verify(parser.parse_args(), Path(folder))
