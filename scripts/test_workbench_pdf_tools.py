#!/usr/bin/env python3
"""Real Linux Workbench without Poppler and with the three original utilities.

Only disposable child profiles and PATH directories are changed. Run serially:
this test owns 127.0.0.1:8792 for each short, separately identified process.
"""
import argparse
import base64
import http.client
import json
import os
from pathlib import Path
import shlex
import shutil
import tempfile

from test_pdf_citation import make_pdf
from test_workbench_layout import CLIENT, HOST, PORT, cli, credentials, expect, fresh, profile, workbench

TOOLS = ("pdfinfo", "pdftotext", "pdftoppm")


def upload(book, filename, content, headers):
    conn = http.client.HTTPConnection(HOST, PORT, timeout=5)
    try:
        conn.request("POST", f"/ui/import/{book}/{filename}", content,
                     {"Content-Type": "application/octet-stream", **headers})
        response = conn.getresponse()
        value = response.read()
        assert response.status == 200, (response.status, value)
        return json.loads(value)
    finally:
        conn.close()


def verify(args, root):
    # Do not inherit the operator's shell or wrappers. Only these actual
    # system utilities intentionally populate the child search directory.
    real = {tool: shutil.which(tool, path=os.defpath) for tool in TOOLS}
    assert all(real.values()), f"Poppler binaries required on the test runner: {real}"
    empty, full = root / "empty-bin", root / "pdf-bin"
    start_profile = profile(root / "profile")
    empty.mkdir()
    full.mkdir()
    for name, binary in real.items():
        (full / name).symlink_to(binary)
    env = {**start_profile, "PATH": str(empty)}
    available = {**start_profile, "PATH": str(full)}
    db = root / "workspace.sqlite"
    book, note = fresh(), fresh()
    for ident, title, content in (
        (book, "Disposable notebook", {"kind": "book"}),
        (note, "Offline Markdown", {"kind": "note", "text": "This note does not need PDF tools."}),
    ):
        cli(args.engine, db, env, "run", payload={"request": fresh(), "command": {
            "op": "apply", "change": {"op": "create", "id": ident, "book": book,
                                      "title": title, "content": content},
        }})
    source = root / "captured.pdf"
    make_pdf(source)
    with workbench(args.workbench, db, available) as first_session:
        h = credentials(first_session)
        indexed = upload(book, "indexed.pdf", source.read_bytes(), h)
        assert indexed["indexed"], indexed
        page_request = {"id": indexed["id"], "index": 0}
        original_page = expect("page", page_request, h)
        assert original_page["words"] and original_page["pages"] == 2
        assert base64.b64decode(original_page["src"].split(",")[1]).startswith(b"\x89PNG\r\n\x1a\n")

    with workbench(args.workbench, db, env) as session:
        h = credentials(session)
        assert expect("status", {}, CLIENT)["model"] is None
        expect("page", page_request, credentials(first_session), 412)
        expect("page", page_request, h, 424)
        expect("page", {**page_request, "restore": {"rev": 1, "book": book}}, h, 424)
        expect("page", {**page_request, "restore": {"rev": 2, "book": book}}, h, 409)
        expect("page", {"id": fresh(), "index": 0}, h, 409)
        expect("cite", dict(source=indexed["id"], index=0, token=original_page["token"], first=0,
                            last=2, note=note, rev=1, request=fresh()), h, 424)
        # Previously extracted text still supports preview; a freshly imported
        # source remains intact despite its text index not being available.
        assert "Standard error" in expect("query", {"op": "parts", "id": indexed["id"], "offset": 0}, h)[0]["text"]
        pending = upload(book, "needs-extraction.pdf", source.read_bytes(), h)
        assert not pending["indexed"]
        assert expect("query", {"op": "parts", "id": pending["id"], "offset": 0}, h) == []
        expect("page", {"id": pending["id"], "index": 0}, h, 424)
        assert expect("query", {"op": "get", "id": note}, h)["content"]["text"].startswith("This note")
        edited = "Edited in the real Workbench without PDF or AI."
        expect("run", {"request": fresh(), "command": {"op": "apply", "change": {
            "op": "edit", "id": note, "rev": 1, "text": edited,
        }}}, h)
        assert expect("query", {"op": "get", "id": note}, h)["content"]["text"] == edited
        activity = expect("run", {"request": fresh(), "command": {"op": "create_activity", "activity": {
            "source": note, "rev": 2, "topic": "Arithmetic", "prompt": "2+2?",
            "explanation": "Four.", "exercise": {"kind": "fill", "accepted": ["4"]},
        }}}, h)
        assert expect("run", {"request": fresh(), "command": {
            "op": "submit", "activity": activity["id"], "reply": "4",
        }}, h)["correct"] is True

    for missing in TOOLS:
        # Test every launch site, including failure after successful extraction
        # of text and geometry when only the renderer is unavailable.
        limited = root / f"without-{missing}"
        limited.mkdir()
        for name, binary in real.items():
            if name != missing:
                (limited / name).symlink_to(binary)
        with workbench(args.workbench, db, {**env, "PATH": str(limited)}) as session:
            expect("page", page_request, credentials(session), 424)

    with workbench(args.workbench, db, available) as session:
        h = credentials(session)
        assert expect("page", page_request, h) == original_page
        recovered = expect("page", {"id": pending["id"], "index": 0}, h)
        assert recovered["src"] == original_page["src"]
        expect("page", {**page_request, "index": 800}, h, 409)
        corrupt = upload(book, "damaged.pdf", b"%PDF-1.7\nnot a PDF container", h)
        expect("page", {"id": corrupt["id"], "index": 0}, h, 409)
        assert expect("query", {"op": "get", "id": note}, h)["content"]["text"] == edited
        assert expect("query", {"op": "progress", "book": book}, h)["earned"] == 1

    # Keep rendering with real Poppler. Simulate a missing display font on
    # stderr independently of the fonts installed on the CI machine.
    warning = root / "font-warning"
    warning.mkdir()
    for name in ("pdfinfo", "pdftotext"):
        (warning / name).symlink_to(real[name])
    wrapper = warning / "pdftoppm"
    wrapper.write_text("#!/bin/sh\n"
                       "echo \"Syntax Error: Couldn't find a font for 'private-font-name'\" >&2\n"
                       f"exec {shlex.quote(real['pdftoppm'])} \"$@\"\n")
    wrapper.chmod(0o700)
    with workbench(args.workbench, db, {**env, "PATH": str(warning)}) as session:
        h = credentials(session)
        warned = expect("page", page_request, h)
        assert warned == {**original_page, "font_warning": True}
        # Rendering diagnostics must not change the word layer or token.
        result = expect("cite", dict(source=indexed["id"], index=0, token=original_page["token"],
                                     first=0, last=1, note=note, rev=2, request=fresh()), h)
        assert result["rev"] == 3

    print("PASS isolated PATH: unavailable PDF tools -> HTTP 424; "
          "indexed fallback, intact imports, Markdown edit, Studio grading, original Poppler recovery, font warning and citation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbench", type=lambda p: Path(p).resolve(strict=True))
    parser.add_argument("engine", type=lambda p: Path(p).resolve(strict=True))
    with tempfile.TemporaryDirectory(prefix="gewu-pdf-tools-") as directory:
        verify(parser.parse_args(), Path(directory))
