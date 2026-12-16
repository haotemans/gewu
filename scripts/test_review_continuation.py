"""Real local CLI/HTTP continuation, using only isolated synthetic databases."""
import json
import os
from pathlib import Path
import secrets
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from uuid import uuid4

BIN = Path(sys.argv[1]).resolve()
URL = "http://127.0.0.1:8789/v3/progress"
ENV = {**os.environ, "GEWU_PROGRESS_TOKEN": secrets.token_hex(32),
       "NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"}
ENV.pop("GEWU_DEVICES", None)


def uid():
    return str(uuid4())


def call(device, action, **data):
    return json.loads(subprocess.check_output(
        [BIN / "gewu-engine", device, action], input=json.dumps(data).encode(), timeout=15
    ))


def write(device, op, request=None, **data):
    return call(device, "run", request=request or uid(), command=dict(op=op, **data))


def sync(device):
    subprocess.check_call([BIN / "gewu-progress", device, "sync", book, URL], env=ENV, timeout=15)


def seed(device, *, differing=False):
    for key, body in [(book, {"kind": "book"}), (source, {"kind": "note", "text": "secret-note"})]:
        write(device, "apply", change=dict(op="create", id=key, book=book, title="secret-title", content=body))
    write(device, "create_activity", request=question, activity=dict(
        topic="secret-topic", requires=None, source=source, rev=1,
        prompt="secret-other-question" if differing else "secret-question",
        explanation="secret-explanation",
        exercise=dict(kind="fill", accepted=["secret-other-correct" if differing else "secret-correct"]),
    ))


def private_snapshot(device, op, path):
    env = {**ENV, "GEWU_BACKUP_PASSWORD": "temporary-synthetic-backup"}
    return json.loads(subprocess.check_output(
        [BIN / "gewu-engine", device, op, path], env=env, timeout=30
    ))


def check(device, expected):
    result = call(device, "query", op="review_continuation", book=book)
    items = [] if not expected else [dict(question=question, failed_tips=1, step=expected)]
    assert result == dict(book=book, items=items, after=None), result


with tempfile.TemporaryDirectory() as root:
    a, b, c, server = (Path(root) / f"{x}.sqlite" for x in "abcs")
    book, source, question = uid(), uid(), uid()
    # A and B have identical content but separate provenance. C starts empty.
    seed(a)
    seed(b)

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 8789))  # Never use a pre-existing personal server.
    process = subprocess.Popen([BIN / "gewu-progress-server", server], env=ENV)
    try:
        deadline = time.monotonic() + 10
        while True:
            if process.poll() is not None:
                raise RuntimeError("isolated server exited")
            try:
                with socket.create_connection(("127.0.0.1", 8789), timeout=0.5):
                    break
            except OSError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.05)
        wrong = write(a, "submit", activity=question, reply="secret-wrong")
        assert not wrong["correct"]
        sync(a)
        sync(c)
        sync(b)
        check(c, "need_material")
        with sqlite3.connect(c) as db:
            assert "secret-" not in "\n".join(db.iterdump())
        check(a, "retry_activity")
        check(b, "verify_material")  # Even identical-looking material is unverified.
        assert not call(b, "query", op="mastery", book=book)
        seed(c, differing=True)  # Same book / activity / source UUID and rev, different material.
        assert call(c, "query", op="activity", id=question)["prompt"] == "secret-other-question"
        check(c, "verify_material")

        # The user may still practice privately. A verified local grade does
        # not consume another device's unverified causal branch.
        for device, answer in [(b, "secret-correct"), (c, "secret-other-correct")]:
            attempt = uid()
            for _ in range(2):
                assert write(device, "submit", request=attempt, activity=question, reply=answer)["correct"]
            sync(device)
        for device in (a, b, c):
            sync(device)
            check(device, "retry_activity" if device == a else "verify_material")
            assert call(device, "query", op="progress", book=book) == dict(
                attempts=3, earned=2, possible=3, review=[question],
            )

        # Separately authorized encrypted backup carries actual material and
        # graded response. Different definitions conflict without affecting C.
        manifest = private_snapshot(a, "incremental", Path(root) / "synthetic-backup")["manifest"]
        assert private_snapshot(c, "merge-snapshot", manifest)["state"] == "conflict"
        check(c, "verify_material")
        assert call(c, "query", op="activity", id=question)["prompt"] == "secret-other-question"
        assert private_snapshot(b, "merge-snapshot", manifest)["state"] == "merged"
        check(b, "retry_activity")
        retry = uid()
        for _ in range(2):
            assert write(b, "submit", request=retry, activity=question, reply="secret-correct")["correct"]
        sync(b)
        for device in (c, a, b):
            sync(device)
            check(device, None)
            assert call(device, "query", op="progress", book=book) == dict(
                attempts=4, earned=3, possible=4, review=[],
            )
        with sqlite3.connect(server) as db:
            assert "secret-" not in "\n".join(db.iterdump())
        print("PASS v3 CLI/HTTP: identical/different unverified, private merge conflict, verified retry, two safe replays")
    finally:
        process.terminate()
        process.wait(timeout=10)
