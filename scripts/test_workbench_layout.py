#!/usr/bin/env python3
"""Exercise the actual local Workbench layout API on disposable databases.

Run the test serially: the host takes the application's fixed 127.0.0.1:8792
port. The optional --backup requires a gewu-engine binary built with backup.
No real model keys, desktop window or user database are needed.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import http.client
import json
import os
import sqlite3
from pathlib import Path
from queue import Empty, Queue
import subprocess
import sys
import tempfile
from threading import Barrier, Thread
from uuid import uuid4

sys.dont_write_bytecode = True
from test_pdf_citation import make_pdf

HOST = "127.0.0.1"
PORT = 8792
READY = f"GEWU http://{HOST}:{PORT}"
CLIENT = {"x-gewu-client": "workbench"}
NOTE_TEXT = "SYNTHETIC NOTE BODY NOT PART OF THE LAYOUT"


def fresh():
    return str(uuid4())


def profile(root):
    """Inherit only OS/executable lookup essentials, never GEWU/model settings."""
    env = {key: os.environ[key] for key in ("PATH", "SystemRoot", "WINDIR", "SystemDrive", "COMSPEC")
           if key in os.environ}
    locations = {
        "HOME": root / "home",
        "USERPROFILE": root / "home",
        "LOCALAPPDATA": root / "local-appdata",
        "APPDATA": root / "roaming-appdata",
        "XDG_STATE_HOME": root / "state",
        "XDG_DATA_HOME": root / "data",
        "XDG_CONFIG_HOME": root / "config",
        "XDG_CACHE_HOME": root / "cache",
        "TEMP": root / "temp",
        "TMP": root / "temp",
        "TMPDIR": root / "temp",
    }
    for path in set(locations.values()):
        path.mkdir(parents=True)
    return {**env, **{key: str(path) for key, path in locations.items()},
            "GEWU_BACKUP_PASSWORD": "disposable-layout-fixture"}


def request(route, payload, headers):
    conn = http.client.HTTPConnection(HOST, PORT, timeout=5)
    try:
        # Direct loopback connection. Do not follow redirects or use HTTP proxies.
        conn.request("POST", "/ui/" + route, json.dumps(payload),
                     {"Content-Type": "application/json", **headers})
        reply = conn.getresponse()
        data = reply.read()
        return reply.status, data
    finally:
        conn.close()


def expect(route, payload, headers, status=200):
    code, body = request(route, payload, headers)
    assert code == status, (route, payload, status, code, body)
    if code == 200:
        return json.loads(body)
    return None


@contextmanager
def workbench(binary, db, env, *, abrupt=False, args=()):
    """Wait only for this child's readiness banner before calling the port."""
    with tempfile.TemporaryFile(dir=env["TMPDIR"]) as stderr:
        with subprocess.Popen([binary, db, *args], cwd=db.parent, env=env, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=stderr, text=True,
                              encoding="utf8", errors="replace") as child:
            lines = Queue()

            def read_stdout():
                try:
                    for line in child.stdout:
                        if line.strip() == READY:
                            lines.put(True)
                finally:
                    lines.put(False)

            pump = Thread(target=read_stdout, daemon=True)
            pump.start()
            try:
                try:
                    started = lines.get(timeout=15)
                except Empty:
                    raise RuntimeError("Timed out waiting for the Workbench readiness banner") from None
                if not started or child.poll() is not None:
                    raise RuntimeError("Workbench exited before becoming ready; ensure port 8792 is free")
                status = expect("status", {}, CLIENT)
                session = status["session"]
                assert isinstance(session, str) and session, status
                yield session
            except Exception:
                size = stderr.seek(0, os.SEEK_END)
                stderr.seek(max(0, size - 4096))
                if tail := stderr.read():
                    print(tail.decode("utf8", "replace"), file=sys.stderr)
                raise
            finally:
                if child.poll() is None:
                    if abrupt:
                        child.kill()
                    else:
                        child.terminate()
                    try:
                        child.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait(timeout=5)
                pump.join(timeout=5)


def cli(binary, db, env, *args, payload=None):
    result = subprocess.run([binary, db, *args], cwd=db.parent, env=env,
                            input=json.dumps(payload), text=True, encoding="utf8",
                            capture_output=True, timeout=60)
    assert result.returncode == 0, (args, result.returncode, result.stderr, result.stdout)
    return json.loads(result.stdout) if result.stdout.strip() else None


def credentials(session):
    return {**CLIENT, "x-gewu-session": session}


def layout_get(session, *, window="main", book=None):
    payload = dict(op="get", window=window)
    if book is not None:
        payload["book"] = book
    data = expect("layout", payload, credentials(session))
    assert type(data["generation"]) is int and data["generation"] >= 0, data
    return data


def layout_save(session, book, value, *, window="main", expected, status=200, canonical=None):
    data = expect("layout", dict(op="save", window=window, book=book, expected=expected,
                                 layout=value), credentials(session), status)
    if status == 200:
        assert data["book"] == book and data["layout"] == (value if canonical is None else canonical), data
        assert type(data["generation"]) is int and data["generation"] > expected, data
    return data


def concurrent_profiles(session, book, first, second):
    """Two windows may save the same book; one shared generation has only one winner."""
    scopes = ("study-A_2", "x" * 64)
    drafts = (first, second)
    headers = credentials(session)
    for invalid in ("", "x" * 65, "../bad", "two names"):
        expect("layout", dict(op="get", window=invalid), headers, 409)
        layout_save(session, book, first, window=invalid, expected=0, status=409)

    start = Barrier(2, timeout=5)

    def save(window, expected, value):
        start.wait()
        return request("layout", dict(op="save", window=window, book=book,
                                     expected=expected, layout=value), headers)

    with ThreadPoolExecutor(max_workers=2) as pool:
        separate = [pool.submit(save, name, 0, value) for name, value in zip(scopes, drafts)]
        for name, value, future in zip(scopes, drafts, separate):
            code, body = future.result()
            assert code == 200, (code, body)
            assert layout_get(session, window=name) == json.loads(body) == {
                "book": book, "generation": 1, "layout": value,
            }
        shared = [pool.submit(save, scopes[0], 1, value) for value in drafts]
        codes = [future.result()[0] for future in shared]
        assert sorted(codes) == [200, 409], codes
        winner = layout_get(session, window=scopes[0])
        assert winner == {"book": book, "generation": 2, "layout": drafts[codes.index(200)]}
        assert layout_get(session, window=scopes[1])["layout"] == second
    return winner


def verify(args, root):
    env = profile(root / "profile")
    db_dir = root / "workspace"
    db_dir.mkdir()
    db = db_dir / "workspace.sqlite"

    def run(*command, payload=None):
        return cli(args.engine, db, env, *command, payload=payload)

    def apply(**change):
        return run("run", payload=dict(request=fresh(), command=dict(op="apply", change=change)))

    def timeline():
        return run("query", payload=dict(op="timeline"))

    book_a, book_b, note_a, note_b, pdf = (fresh() for _ in range(5))
    for book, note, title in [(book_a, note_a, "A"), (book_b, note_b, "B")]:
        apply(op="create", id=book, book=book, title=title, content={"kind": "book"})
        apply(op="create", id=note, book=book, title=f"Notes {title}",
              content={"kind": "note", "text": NOTE_TEXT})
    alternate = fresh()
    apply(op="create", id=alternate, book=book_a, title="A2",
          content={"kind": "note", "text": NOTE_TEXT})
    more = [fresh() for _ in range(11)]
    for i, identifier in enumerate(more, 3):
        apply(op="create", id=identifier, book=book_a, title=f"A{i}",
              content={"kind": "note", "text": NOTE_TEXT})
    source = root / "paper.pdf"
    make_pdf(source)
    doc = run("import", fresh(), pdf, book_a, source.name, source)
    original_timeline = timeline()
    db_files = set(db_dir.rglob("*"))
    assert original_timeline and db in db_files

    a = dict(note=note_a, pdf=dict(id=pdf, rev=doc["rev"], page=1, whole_page=True), split=0.425)
    b = dict(note=note_b, pdf=None, split=0.625)
    auxiliary = dict(note=note_a, pdf=None, split=0.5)
    get_last = dict(op="get", window="main")
    backup = root / "backup.gewu"

    with workbench(args.workbench, db, env) as session:
        expect("layout", get_last, {}, 403)
        code, body = request("layout", get_last, CLIENT)
        assert code in {401, 403, 412}, ("layout accepted missing session", code, body)
        expect("layout", get_last, credentials("obsolete-session"), 412)
        default = layout_get(session)
        assert default["book"] is None and default["layout"] is None, default

        before_a = layout_get(session, book=book_a)
        assert before_a["layout"] is None, before_a
        saved_a = layout_save(session, book_a, a, expected=before_a["generation"])
        assert layout_get(session) == saved_a
        layout_save(session, book_a, auxiliary, expected=before_a["generation"], status=409)
        assert layout_get(session, book=book_a) == saved_a

        before_b = layout_get(session, book=book_b)
        before_secondary = layout_get(session, book=book_a, window="secondary")
        assert before_b["layout"] is None, before_b
        assert before_secondary["layout"] is None, before_secondary
        layout_save(session, book_b, b, expected=before_b["generation"])
        layout_save(session, book_a, auxiliary, window="secondary",
                    expected=before_secondary["generation"])

        tab_layout = {**a, "tabs": [alternate, note_a]}
        saved_tabs = layout_save(session, book_a, tab_layout, window="tabs", expected=0)
        assert layout_get(session, window="tabs") == saved_tabs
        layout_save(session, book_a, {**tab_layout, "tabs": [note_a, note_b]},
                    window="tabs", expected=saved_tabs["generation"], status=409)
        layout_save(session, book_a, {**tab_layout, "tabs": [note_a, note_a]},
                    window="tabs", expected=saved_tabs["generation"], status=409)
        layout_save(session, book_a, tab_layout, window="older", expected=0)
        assert layout_get(session, window="tabs") == saved_tabs

        # An existing six-tab profile needs no migration; use the same generation
        # to expand and then reorder it. Invalid extensions must be atomic.
        ids = [alternate, *more[:-1], note_a]
        six = [*ids[:5], note_a]
        legacy = layout_save(session, book_a, {**a, "tabs": six}, window="six", expected=0)
        initial = layout_save(session, book_a, {**a, "tabs": six}, window="wide", expected=0)
        full = layout_save(session, book_a, {**a, "tabs": ids}, window="wide",
                           expected=initial["generation"])
        moved = [*ids[:-2], note_a, ids[-2]]
        wide = layout_save(session, book_a, {**a, "tabs": moved}, window="wide",
                           expected=full["generation"])
        for invalid in ([*moved, more[-1]], [*moved[:-1], note_b], [*moved[:-1], pdf],
                        [*moved[:-1], note_a], [*moved[:-2], more[-1]]):
            layout_save(session, book_a, {**a, "tabs": invalid}, window="wide",
                        expected=wide["generation"], status=409)
        layout_save(session, book_a, full["layout"], window="wide",
                    expected=full["generation"], status=409)
        assert layout_get(session, window="wide") == wide

        def with_zoom(percent):
            return {**a, "pdf": {**a["pdf"], "zoom_percent": percent}}

        saved_zoom = layout_save(session, book_a, with_zoom(175), window="pdf-zoom", expected=0)
        zoom_older = layout_save(session, book_a, with_zoom(225), window="zoom-older", expected=0)
        assert layout_get(session, window="pdf-zoom", book=book_b)["layout"] is None
        assert layout_get(session, window="pdf-zoom") == saved_zoom
        for bad in (175.5, "175"):
            layout_save(session, book_a, with_zoom(bad), window="pdf-zoom",
                        expected=saved_zoom["generation"], status=409)
        layout_save(session, book_a, with_zoom(200), window="pdf-zoom", expected=0, status=409)
        assert layout_get(session, window="pdf-zoom") == saved_zoom
        floor = layout_save(session, book_a, with_zoom(-31), window="zoom-reset",
                            expected=0, canonical=with_zoom(50))
        ceiling = layout_save(session, book_a, with_zoom(900), window="zoom-reset",
                              expected=floor["generation"], canonical=with_zoom(400))
        assert layout_get(session, window="zoom-reset") == ceiling
        cleared_zoom = layout_save(session, book_a, a, window="zoom-reset", expected=ceiling["generation"])

        def with_scroll(x, y):
            return {**a, "pdf": {**a["pdf"], "zoom_percent": 175,
                                 "scroll_position": {"x_ppm": x, "y_ppm": y}}}

        saved_scroll = layout_save(session, book_a, with_scroll(250000, 340000),
                                   window="pdf-scroll", expected=0)
        assert layout_get(session, book=book_b, window="pdf-scroll")["layout"] is None
        assert layout_get(session, window="pdf-zoom") == saved_zoom
        assert layout_get(session, window="pdf-scroll") == saved_scroll
        layout_save(session, book_a, with_scroll(0, 140000), window="pdf-scroll", expected=0, status=409)
        layout_save(session, book_a, with_scroll(1.5, 200000), window="pdf-scroll", expected=1, status=409)
        assert layout_get(session, window="pdf-scroll") == saved_scroll
        clipped = layout_save(session, book_a, with_scroll(-9, 1100000), window="scroll-older",
                              expected=0, canonical=with_scroll(0, 1000000))
        assert layout_get(session, window="scroll-older") == clipped
        reset_scroll = layout_save(session, book_a, with_scroll(5, 10), window="scroll-reset", expected=0)
        reset_scroll = layout_save(session, book_a, a, window="scroll-reset", expected=reset_scroll["generation"])

        winner = concurrent_profiles(session, book_a, tab_layout, {**tab_layout, "note": alternate})
        saved_a = layout_get(session, book=book_a)
        saved_b = layout_get(session, book=book_b)
        saved_secondary = layout_get(session, window="secondary")
        assert (saved_a["book"], saved_a["layout"]) == (book_a, a), saved_a
        assert (saved_b["book"], saved_b["layout"]) == (book_b, b), saved_b
        assert (saved_secondary["book"], saved_secondary["layout"]) == (book_a, auxiliary)
        assert layout_get(session) == saved_b  # Reading A did not change B's last selection.
        assert timeline() == original_timeline

    state_dirs = (Path(env["XDG_STATE_HOME"]), Path(env["LOCALAPPDATA"]))
    sidecars = [p for folder in state_dirs for p in folder.rglob("*")
                if p.is_file() and not p.is_symlink() and
                p.resolve().is_relative_to(folder.resolve())]
    assert sidecars, "missing local profile sidecar"
    assert any(p.read_bytes().startswith(b"SQLite format 3\0") for p in sidecars), sidecars
    assert all(NOTE_TEXT.encode("utf8") not in p.read_bytes() for p in sidecars), sidecars
    db_after = set(db_dir.rglob("*"))
    sqlite_aux = {db.with_name(db.name + suffix) for suffix in ("-wal", "-shm", "-journal")}
    assert db_after - sqlite_aux == db_files - sqlite_aux, db_after

    with sqlite3.connect(next(p for p in sidecars if p.name.endswith(".layout.sqlite"))) as sidecar:
        base = sidecar.execute("SELECT layout FROM reading_layout WHERE window='older'").fetchone()[0]
        assert json.loads(base) == a  # base row is still readable by the previous host
        sidecar.execute("UPDATE reading_layout SET generation=generation+1 WHERE window='older'")
        zoom_base = sidecar.execute("SELECT layout FROM reading_layout WHERE window='zoom-older'").fetchone()[0]
        assert json.loads(zoom_base) == a  # no new field in the old host's JSON
        sidecar.execute("UPDATE reading_layout SET generation=generation+1 WHERE window='zoom-older'")
        assert not sidecar.execute(
            "SELECT 1 FROM reading_pdf_zoom WHERE window='zoom-reset'").fetchone()
        scroll_base = sidecar.execute(
            "SELECT layout FROM reading_layout WHERE window='scroll-older'").fetchone()[0]
        assert json.loads(scroll_base) == a
        sidecar.execute("UPDATE reading_layout SET generation=generation+1 WHERE window='scroll-older'")
        assert not sidecar.execute(
            "SELECT 1 FROM reading_pdf_scroll WHERE window='scroll-reset'").fetchone()


    with workbench(args.workbench, db, env) as second_session:
        assert second_session != session
        expect("layout", get_last, credentials(session), 412)
        assert layout_get(second_session) == saved_b
        assert layout_get(second_session, book=book_a) == saved_a
        assert layout_get(second_session, window="secondary") == saved_secondary
        assert layout_get(second_session, window="study-A_2") == winner
        assert timeline() == original_timeline

        assert layout_get(second_session, window="tabs") == saved_tabs
        assert layout_get(second_session, window="older")["layout"] == a
        assert layout_get(second_session, window="six") == legacy
        assert layout_get(second_session, window="wide") == wide
        assert layout_get(second_session, window="pdf-zoom") == saved_zoom
        assert layout_get(second_session, window="pdf-scroll") == saved_scroll
        assert layout_get(second_session, window="scroll-reset") == reset_scroll
        assert layout_get(second_session, window="scroll-older") == {
            **clipped, "layout": a, "generation": clipped["generation"] + 1,
        }
        assert layout_get(second_session, window="zoom-reset") == cleared_zoom
        assert layout_get(second_session, window="zoom-older") == {
            **zoom_older, "layout": a, "generation": zoom_older["generation"] + 1,
        }
        apply(op="archive", id=note_a, rev=1, archived=True)
        assert layout_get(second_session, window="wide")["layout"] == {
            **a, "note": alternate, "tabs": [identifier for identifier in moved if identifier != note_a]
        }
        assert layout_get(second_session, window="tabs")["layout"] == {**a, "note": alternate}
        apply(op="archive", id=note_a, rev=2, archived=False)
        apply(op="rename", id=pdf, rev=doc["rev"], title="new-version.pdf")
        assert layout_get(second_session, window="pdf-zoom") == {
            **saved_zoom, "layout": {**a, "pdf": None},
        }
        assert layout_get(second_session, window="pdf-scroll") == {
            **saved_scroll, "layout": {**a, "pdf": None},
        }
        apply(op="archive", id=pdf, rev=doc["rev"] + 1, archived=True)
        archive_timeline = timeline()
        assert len(archive_timeline) > len(original_timeline)
        sanitized = layout_get(second_session, book=book_a)
        assert sanitized["layout"] == {**a, "pdf": None}, sanitized
        assert layout_get(second_session) == saved_b
        assert timeline() == archive_timeline

    other_env = profile(root / "second-profile")
    with workbench(args.workbench, db, other_env) as independent_session:
        isolated = layout_get(independent_session, book=book_a)
        assert isolated["layout"] is None, isolated
        assert layout_get(independent_session)["book"] is None
        assert layout_get(independent_session, window="pdf-zoom", book=book_a)["layout"] is None
        assert layout_get(independent_session, window="pdf-scroll", book=book_a)["layout"] is None
    print("PASS layout: session, stale write, notebook/window/profile isolation, concurrent writes, restart, "
          "six/twelve tabs, fixed zoom and PDF offset clamps, revision reset, old-host compatibility, unchanged events", flush=True)

    if args.backup:
        run("backup", backup)
        restored = db.parent / "restored.sqlite"
        restored_env = profile(root / "restore-profile")
        cli(args.engine, restored, restored_env, "restore", backup)
        restored_note = cli(args.engine, restored, restored_env, "query",
                            payload=dict(op="get", id=note_a))
        assert restored_note["content"]["text"] == NOTE_TEXT
        with workbench(args.workbench, restored, restored_env) as restored_session:
            isolated = layout_get(restored_session, book=book_a)
            assert isolated["layout"] is None, isolated
            assert layout_get(restored_session)["book"] is None
            assert layout_get(restored_session, window="pdf-zoom", book=book_a)["layout"] is None
            assert layout_get(restored_session, window="pdf-scroll", book=book_a)["layout"] is None
        print("PASS backup: database restores note content without importing local layout")
    else:
        print("NOT RUN: encrypted backup verification requires --backup and backup-enabled CLI")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbench", type=lambda p: Path(p).resolve(strict=True))
    parser.add_argument("engine", type=lambda p: Path(p).resolve(strict=True))
    parser.add_argument("--backup", action="store_true",
                        help="verify an encrypted backup using a backup-enabled gewu-engine")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="gewu-layout-test-") as folder:
        verify(args, Path(folder))


if __name__ == "__main__":
    main()
