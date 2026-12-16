#!/usr/bin/env python3
"""Real loopback host: persisted same-page citations into a checkpointed note.

Run serially: Workbench listens on 127.0.0.1:8792. Requires Poppler.
This checks host requests, not UI focus, scrolling, or native IME.
"""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

from test_pdf_citation import QUOTE, make_pdf
from test_workbench_layout import cli, credentials, expect, fresh, profile, workbench


def verify(args, root):
    env = profile(root / "profile")
    db = root / "workspace.sqlite"
    book, note, pdf, slot = (fresh() for _ in range(4))
    for doc, content in [(book, {"kind": "book"}), (note, {"kind": "note", "text": "标题"})]:
        cli(args.engine, db, env, "run", payload={
            "request": fresh(), "command": {
                "op": "apply", "change": {
                    "op": "create", "id": doc, "book": book, "title": doc, "content": content,
                },
            },
        })
    source = root / "duplicate.pdf"
    make_pdf(source, repeated=True)
    file = cli(args.engine, db, env, "import", fresh(), pdf, book, source.name, source)
    draft = "标题\n\n论文笔记😀：保留未提交的修改。"
    links = [fresh(), fresh()]

    def query(op, token, **payload):
        return expect("query", {"op": op, **payload}, credentials(token))

    with workbench(args.workbench, db, env) as token:
        headers = credentials(token)
        expect("checkpoint", dict(op="put", slot=slot, doc=note, rev=1,
                                 generation=1, text=draft), headers)
        head = expect("checkpoint", dict(op="publish", slot=slot, generation=1,
                                        copy=False, book=book), headers)
        assert head["rev"] == 2
        page = expect("page", dict(id=pdf, index=0), headers)
        restore = dict(book=book, rev=file["rev"])
        assert expect("page", dict(id=pdf, index=0, restore=restore), headers) == page
        last = expect("page", dict(id=pdf, index=1), headers)
        resumed = expect("page", dict(id=pdf, index=99, restore=restore), headers)
        assert resumed == last and resumed["index"] == 1 and resumed["pages"] == 2
        assert resumed["token"] != page["token"]
        expect("page", dict(id=pdf, index=99), headers, 409)
        for invalid in [None, {}, dict(restore, rev=file["rev"] + 1), dict(restore, book=fresh())]:
            expect("page", dict(id=pdf, index=99, restore=invalid), headers, 409)
        expect("cite", dict(source=pdf, index=99, token=last["token"], first=0,
                            last=1, note=note, rev=2, request=fresh()), headers, 409)
        count = len(QUOTE.split())
        assert len(page["words"]) == 2 * count
        for i, link in enumerate(links):
            change = dict(source=pdf, index=0, token=page["token"], first=i * count,
                          last=(i + 1) * count - 1, note=note, rev=2 + i, request=link)
            expect("cite", change, headers)
            assert expect("cite", change, headers)["rev"] == 3 + i  # request replay
        value = query("get", token, id=note)
        assert value["rev"] == 4
        assert value["content"]["text"].startswith(draft + "\n\n")
        assert all(value["content"]["text"].count(f"<!-- gewu:{link} -->") == 1 for link in links)

    with workbench(args.workbench, db, env) as token:
        headers = credentials(token)
        assert query("get", token, id=note) == value
        found = query("links", token, id=note)
        assert {x["link"] for x in found if x["active"]} == set(links)
        first, second = [query("resolve", token, link=link) for link in links]
        assert first["page_index"] == second["page_index"] == 0
        assert first["quote"] == second["quote"] == QUOTE
        assert len(first["rects"]) == len(second["rects"]) >= 2, (first, second)
        assert first["rects"][0]["bottom"] > second["rects"][0]["top"]
        assert query("get", token, id=note) == value  # resolving never writes
        def apply(change, request=None, status=200):
            return expect("run", {"request": request or fresh(), "command": {
                "op": "apply", "change": change,
            }}, headers, status)

        assert [x["rev"] for x in query("history", token, id=note)] == [4, 3, 2, 1]
        assert [x["rev"] for x in query("history", token, id=note, before=3)] == [2, 1]
        assert query("get", token, id=note, version=2)["content"]["text"] == draft
        assert query("get", token, id=note) == value  # opening history never writes
        change = dict(op="restore_note", id=note, rev=4, version=2)
        request = fresh()
        assert apply(change, request)["rev"] == 5
        assert apply(change, request)["rev"] == 5  # retry cannot create a second revision
        assert query("get", token, id=note)["content"]["text"] == draft
        # Another process saved a new title and body after the user opened comparison.
        for edit in [dict(op="rename", id=note, rev=5, title="现在的标题"),
                     dict(op="edit", id=note, rev=6, text="其他窗口的正文")]:
            cli(args.engine, db, env, "run", payload={
                "request": fresh(), "command": {"op": "apply", "change": edit},
            })
        expect("checkpoint", dict(op="put", slot=slot, doc=note, rev=7,
                                 generation=1, text="另一窗口未发布的草稿"), headers)
        restore = dict(op="restore_note", id=note, rev=5, version=4)
        apply(restore, status=409)
        assert query("get", token, id=note)["content"]["text"] == "其他窗口的正文"
        apply({**restore, "rev": 7, "version": 7}, status=409)
        apply({**restore, "id": pdf, "rev": 1, "version": 0}, status=409)
        assert apply({**restore, "rev": 7})["rev"] == 8
        current = query("get", token, id=note)
        assert current["title"] == "现在的标题" and current["book"] == book
        assert current["content"] == value["content"]
        assert query("get", token, id=note, version=7)["content"]["text"] == "其他窗口的正文"
        assert query("resolve", token, link=links[0]) == first
        assert query("resolve", token, link=links[1]) == second
        assert expect("checkpoint", {"op": "list"}, headers)[0]["rev"] == 7

    with workbench(args.workbench, db, env) as token:
        assert query("get", token, id=note) == current
        assert [x["rev"] for x in query("history", token, id=note)] == list(range(8, 0, -1))
    print("PASS PDF resume: physical page cap, version/book pin, strict page and citation bounds")
    print("PASS paired citations: save draft, separate same-page locations, replay, restart, read-only jump")
    print("PASS note history: read-only compare, new restore revision, stale-write rejection, intact drafts and citation anchors")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbench", type=lambda p: Path(p).resolve(strict=True))
    parser.add_argument("engine", type=lambda p: Path(p).resolve(strict=True))
    with TemporaryDirectory(prefix="gewu-paired-citations-") as folder:
        verify(parser.parse_args(), Path(folder))
