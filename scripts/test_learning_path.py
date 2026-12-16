"""Exercise Studio through separate offline CLI processes on a disposable library."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from uuid import uuid4


def uid():
    return str(uuid4())


def call(action, **data):
    out = subprocess.check_output(
        [sys.argv[1], db, action], input=json.dumps(data).encode(), timeout=15
    )
    return json.loads(out)


def write(op, request=None, **params):
    return call("run", request=request or uid(), command=dict(op=op, **params))


with tempfile.TemporaryDirectory() as root:
    db = Path(root) / "study.db"
    book, source = uid(), uid()
    for key, body in [(book, {"kind": "book"}), (source, {"kind": "note", "text": "x+0=x"})]:
        write("apply", change=dict(op="create", id=key, book=book, title="数学", content=body))
    intro, goal = [
        write("create_activity", activity=dict(
            topic=topic, requires=requires, source=source, rev=1,
            prompt="x+0=?", explanation="加法单位元", exercise=dict(kind="fill", accepted=["x"]),
        ))["id"]
        for topic, requires in [("基础", None), ("进阶", "基础")]
    ]

    def plan():
        return call("query", op="learning_path", book=book, goal="进阶")

    for i, reason in enumerate(["diagnose", "retry", "remediate", "reinforce"]):
        step = plan()["next"]
        assert step["reason"] == reason and step["activity"] == intro, step
        assert call("query", op="activity", id=intro)["topic"] == "基础"
        request = dict(request=uid(), activity=intro, reply="wrong" if i < 2 else "x")
        result = write("submit", **request)
        assert result == write("submit", **request)
    path = plan()
    assert path["steps"][0]["attempts"] == 4
    assert path["next"]["activity"] == goal
    assert call("query", op="activity", id=goal)["topic"] == "进阶"
    print("PASS CLI: diagnose → retry → remediate → reinforce → next topic; replays counted once")
