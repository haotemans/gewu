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


def check(device, expected):
    result = call(device, "query", op="review_continuation", book=book)
    items = [] if not expected else [dict(question=question, failed_tips=1, step=expected)]
    assert result == dict(book=book, items=items, after=None), result


with tempfile.TemporaryDirectory() as root:
    a, b, c, server = (Path(root) / f"{x}.sqlite" for x in "abcs")
    book, source, question = uid(), uid(), uid()
    # A and B already own the same materials. C has only the progress database.
    for device in (a, b):
        for key, body in [(book, {"kind": "book"}), (source, {"kind": "note", "text": "secret-note"})]:
            write(device, "apply", change=dict(op="create", id=key, book=book, title="secret-title", content=body))
        write(device, "create_activity", request=question, activity=dict(
            topic="secret-topic", requires=None, source=source, rev=1,
            prompt="secret-question", explanation="secret-explanation",
            exercise=dict(kind="fill", accepted=["secret-correct"]),
        ))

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
        check(b, "retry_activity")
        assert not call(b, "query", op="mastery", book=book)
        assert call(b, "query", op="activity", id=question)["prompt"] == "secret-question"
        retry = uid()
        for _ in range(2):
            assert write(b, "submit", request=retry, activity=question, reply="secret-correct")["correct"]
        sync(b)
        for device in (c, a, b):
            sync(device)
            check(device, None)
            assert call(device, "query", op="progress", book=book) == dict(
                attempts=2, earned=1, possible=2, review=[]
            )
        for path in (server, c):
            with sqlite3.connect(path) as db:
                assert "secret-" not in "\n".join(db.iterdump())
        print("PASS v3 CLI/HTTP: wrong A -> retry B, missing materials C -> replay-safe convergence")
    finally:
        process.terminate()
        process.wait(timeout=10)
