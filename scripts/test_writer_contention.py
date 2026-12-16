"""Exercise the real CLI against a busy SQLite writer and racing revisions."""

from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from threading import Barrier

from test_workbench_layout import cli, fresh, profile


def operation(**change):
    return dict(request=fresh(), command=dict(op="apply", change=change))


def verify(engine, root):
    env = profile(root / "profile")
    db = root / "workspace.sqlite"
    book, note = fresh(), fresh()

    def attempt(payload):
        return subprocess.run(
            [engine, db, "run"], input=json.dumps(payload), text=True, encoding="utf8",
            capture_output=True, timeout=20, cwd=root, env=env,
        )

    def query(op, **args):
        return cli(engine, db, env, "query", payload=dict(op=op, **args))

    for uid, content in [(book, dict(kind="book")), (note, dict(kind="note", text="原文"))]:
        cli(engine, db, env, "run", payload=operation(
            op="create", id=uid, book=book, title="中文测试", content=content,
        ))

    edit = operation(op="edit", id=note, rev=1, text="重试")
    with sqlite3.connect(db) as lock:
        lock.execute("BEGIN IMMEDIATE")
        blocked = attempt(edit)
        assert blocked.returncode and "locked" in blocked.stderr.lower(), blocked
        lock.rollback()
    lock.close()
    assert query("get", id=note)["content"]["text"] == "原文"
    assert len(query("timeline")) == 2

    def race(left, right):
        start = Barrier(2, timeout=10)

        def submit(payload):
            start.wait()
            return attempt(payload)

        with ThreadPoolExecutor(max_workers=2) as pool:
            return list(pool.map(submit, [left, right]))

    # Both windows replay the same request after a timeout: one effective edit.
    first, second = race(edit, edit)
    assert first.returncode == second.returncode == 0, (first, second)
    assert json.loads(first.stdout) == json.loads(second.stdout)
    assert len(query("timeline")) == 3
    assert query("get", id=note)["rev"] == 2

    # Independent edits at rev 2: only one can win, and the loser must see failure.
    changes = [operation(op="edit", id=note, rev=2, text=text) for text in ("甲", "乙")]
    replies = race(*changes)
    winners = [i for i, reply in enumerate(replies) if reply.returncode == 0]
    assert len(winners) == 1, replies
    winner = winners[0]
    assert "stale revision" in replies[1 - winner].stderr.lower(), replies
    saved = query("get", id=note)
    assert saved["rev"] == 3 and saved["content"]["text"] == changes[winner]["command"]["change"]["text"]
    assert query("get", id=note, version=2)["content"]["text"] == "重试"
    assert len(query("timeline")) == 4
    print("PASS SQLite contention, concurrent replay, competing edits and revision history")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="gewu-contention-") as directory:
        verify(Path(sys.argv[1]).resolve(strict=True), Path(directory))
