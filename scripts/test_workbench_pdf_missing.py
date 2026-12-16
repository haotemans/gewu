#!/usr/bin/env python3
"""Real portable-host smoke with Poppler deliberately unavailable (no GUI).

Only disposable child profiles and PATH are changed. Run serially; the actual
Workbench host binds 127.0.0.1:8792. No Windows dependency installation.
"""

import argparse
import hashlib
import os
from pathlib import Path
import sys
import tempfile

sys.dont_write_bytecode = True
from test_pdf_citation import make_pdf
from test_workbench_layout import (
    CLIENT, cli, credentials, expect, fresh, layout_get, layout_save, profile, workbench,
)

TOOLS = ("pdfinfo", "pdftotext", "pdftoppm")
CASE = "G6-WIN-PDF-CLEAN-HOST"


def sterile_profile(root, executable_dirs):
    env = profile(root / "profile")
    empty_bin = root / "empty-bin"
    empty_bin.mkdir()
    # Windows executable lookup is not limited to PATH. Refuse a warmed fixture
    # if the portable host or normal Windows fallback directories contain tools.
    directories = [empty_bin, *executable_dirs]
    if os.name == "nt":
        windows = Path(env["SystemRoot"])
        assert windows.is_dir(), windows
        directories += [windows, windows / "System32", windows / "System"]
        if "WINDIR" in env:
            directories.append(Path(env["WINDIR"]))
    unexpected = [
        directory / (tool + ext) for directory in directories for tool in TOOLS
        for ext in ("", ".exe") if (directory / (tool + ext)).exists()
    ]
    assert not unexpected, ("fixture unexpectedly exposes PDF tools", unexpected)
    return {**env, "PATH": str(empty_bin)}


def verify(args, root):
    db = root / "workspace.sqlite"
    env = sterile_profile(root, (root, args.workbench.parent, args.engine.parent))
    book, note, pdf, text = (fresh() for _ in range(4))
    source, markdown, extracted = (root / name for name in ("原件.pdf", "笔记.md", "索引.txt"))
    make_pdf(source)
    md_before = "# 离线笔记\n\n重启后继续练习。"
    md_after = "# 离线笔记\n\n已保存：不用模型也能学习。"
    indexed_phrase = "Chromatic interval search fixture"
    markdown.write_bytes(md_before.encode("utf-8"))
    extracted.write_bytes(f"{indexed_phrase}.\n".encode("utf-8"))

    def engine(*args_, data=None):
        return cli(args.engine, db, env, *args_, payload=data)

    engine("run", data={"request": fresh(), "command": {"op": "apply", "change": {
        "op": "create", "id": book, "book": book, "title": "离线工作台", "content": {"kind": "book"},
    }}})
    for identifier, path in ((pdf, source), (note, markdown), (text, extracted)):
        engine("import", fresh(), identifier, book, path.name, path)
    assert engine("extract", text)["parts"] == 1  # Genuine local index, not a SQL-seeded stand-in.
    pdf_query = {"op": "get", "id": pdf}
    parts = {"op": "parts", "id": text, "offset": 0}
    hit_query = {"op": "passage_hits", "text": indexed_phrase, "book": book}
    pdf_parts = {**parts, "id": pdf}
    timeline = {"op": "timeline"}
    pdf_before = engine("query", data=pdf_query)
    indexed = engine("query", data=parts)
    hits = engine("query", data=hit_query)
    assert len(indexed) == 1 and indexed[0]["text"] == extracted.read_text(encoding="utf-8"), indexed
    assert [hit["source"]["id"] for hit in hits] == [text], hits
    assert engine("query", data=pdf_parts) == []
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    assert pdf_before["content"]["digest"] == digest, pdf_before

    position = {
        "note": note,
        "pdf": {"id": pdf, "rev": pdf_before["rev"], "page": 1, "whole_page": False,
                "zoom_percent": 175, "scroll_position": {"x_ppm": 220000, "y_ppm": 330000}},
        "split": 0.45,
    }
    page = {"id": pdf, "index": 1}
    resume = {**page, "restore": {"book": book, "rev": pdf_before["rev"]}}

    def expect_unavailable(h):
        expect("page", page, h, 424)
        expect("page", resume, h, 424)
        wrong_version = {**resume, "restore": {**resume["restore"], "rev": pdf_before["rev"] + 1}}
        expect("page", wrong_version, h, 409)

    def assert_library(h):
        assert expect("query", pdf_query, h) == pdf_before
        assert expect("query", pdf_parts, h) == []
        assert expect("query", parts, h) == indexed
        assert expect("query", hit_query, h) == hits

    with workbench(args.workbench, db, env) as before:
        h = credentials(before)
        status = expect("status", {}, CLIENT)
        assert status["model"] is None and status["demo"] is False, status
        saved = layout_save(before, book, position, expected=0)
        original_timeline = expect("query", timeline, h)
        expect_unavailable(h)
        assert_library(h)
        assert layout_get(before, book=book) == saved
        assert expect("query", timeline, h) == original_timeline

        note_query = {"op": "get", "id": note}
        assert expect("query", note_query, h)["content"]["text"] == md_before
        edited = expect("run", {"request": fresh(), "command": {"op": "apply", "change": {
            "op": "edit", "id": note, "rev": 1, "text": md_after,
        }}}, h)
        activity = expect("run", {"request": fresh(), "command": {"op": "create_activity", "activity": {
            "source": note, "rev": edited["rev"], "topic": "算术", "prompt": "2+2?",
            "explanation": "四", "exercise": {"kind": "fill", "accepted": ["4"]},
        }}}, h)
        answer = expect("run", {"request": fresh(), "command": {
            "op": "submit", "activity": activity["id"], "reply": "4",
        }}, h)
        assert answer["correct"] is True, answer
        saved_timeline = expect("query", timeline, h)

    with workbench(args.workbench, db, env) as reopened:
        assert reopened != before
        expect("page", resume, credentials(before), 412)
        h = credentials(reopened)
        assert layout_get(reopened, book=book) == saved
        expect_unavailable(h)
        assert_library(h)
        assert expect("query", note_query, h)["content"]["text"] == md_after
        progress = expect("query", {"op": "progress", "book": book}, h)
        assert progress["earned"] == 1 and progress["possible"] == 1, progress
        assert expect("check", {}, h) == {"ok": True, "full": True}
        assert expect("query", timeline, h) == saved_timeline
        assert layout_get(reopened, book=book) == saved

    exported = root / "重启后导出.pdf"
    engine("export", pdf, exported)
    assert exported.read_bytes() == source.read_bytes(), digest
    print(f"PASS {CASE} ({sys.platform}, host only): startup, PDF 424 vs stale 409, "
          f"identical original SHA-256 {digest}, preserved layout and local text index, "
          "Unicode Markdown, offline Studio, restart and clean integrity check", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbench", type=lambda p: Path(p).resolve(strict=True))
    parser.add_argument("engine", type=lambda p: Path(p).resolve(strict=True))
    with tempfile.TemporaryDirectory(prefix="gewu-pdf-clean-") as directory:
        verify(parser.parse_args(), Path(directory))
