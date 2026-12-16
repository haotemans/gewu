"""Upgrade a workspace produced by the last v1 CLI, not a downgraded v2 fixture.

Usage: python3 scripts/test_workspace_upgrade.py OLD_GEWU_ENGINE NEW_GEWU_ENGINE
The historical implementation at 12dfdb9 generates the v1 database.
"""
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from uuid import UUID


def call(binary, db, action, payload):
    result = subprocess.run(
        [binary, db, action], input=json.dumps(payload), check=True,
        capture_output=True, text=True, encoding="utf-8", timeout=30,
    )
    return json.loads(result.stdout)


def version(path):
    with sqlite3.connect(path) as db:
        return db.execute("PRAGMA user_version").fetchone()[0]


def id_at(index):
    return str(UUID(int=index))


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    old, new = (Path(arg).resolve(strict=True) for arg in sys.argv[1:])
    book, note = id_at(1), id_at(2)
    commands = [
        dict(op="create", book=book, id=book, title="数学", content={"kind": "book"}),
        dict(op="create", book=book, id=note, title="微积分", content={
            "kind": "note", "text": "旧笔记：变化率。\n"
        }),
        dict(op="edit", id=note, rev=1, text="新修订：瞬时变化率。\n"),
    ]
    with tempfile.TemporaryDirectory(prefix="gewu-upgrade-") as tmp:
        db = Path(tmp) / "workspace.sqlite"
        requests = [dict(request=id_at(i + 10), command=dict(op="apply", change=change))
                    for i, change in enumerate(commands)]
        expected = [call(old, db, "run", payload) for payload in requests]
        original = call(old, db, "query", dict(op="get", id=note, version=1))
        current = call(old, db, "query", dict(op="get", id=note))
        history = call(old, db, "query", dict(op="history", id=note))
        timeline = call(old, db, "query", dict(op="timeline"))
        assert version(db) == 1, "expected an actual v1 workspace from the old CLI"
        assert call(new, db, "query", dict(op="get", id=note)) == current
        assert version(db) == 2
        assert call(new, db, "query", dict(op="get", id=note, version=1)) == original
        assert call(new, db, "query", dict(op="history", id=note)) == history
        assert call(new, db, "run", requests[-1]) == expected[-1]
        assert call(new, db, "query", dict(op="timeline")) == timeline
        hits = call(new, db, "query", dict(op="search", book=book, text="瞬时变化率"))
        assert any(item["id"] == note for item in hits), hits
        assert version(db) == 2
    print("PASS actual v1 → v2: Chinese notes, history, events, idempotent replay, search")


if __name__ == "__main__":
    main()
