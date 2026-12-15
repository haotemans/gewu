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
    cli(args.engine, db, env, "import", fresh(), pdf, book, source.name, source)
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
        assert query("get", token, id=note) == value
        found = query("links", token, id=note)
        assert {x["link"] for x in found if x["active"]} == set(links)
        first, second = [query("resolve", token, link=link) for link in links]
        assert first["page_index"] == second["page_index"] == 0
        assert first["quote"] == second["quote"] == QUOTE
        assert len(first["rects"]) == len(second["rects"]) >= 2, (first, second)
        assert first["rects"][0]["bottom"] > second["rects"][0]["top"]
        assert query("get", token, id=note) == value  # resolving never writes
    print("PASS paired citations: save draft, separate same-page locations, replay, restart, read-only jump")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbench", type=lambda p: Path(p).resolve(strict=True))
    parser.add_argument("engine", type=lambda p: Path(p).resolve(strict=True))
    with TemporaryDirectory(prefix="gewu-paired-citations-") as folder:
        verify(parser.parse_args(), Path(folder))
