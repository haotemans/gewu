"""Separate CLI processes exercise offline plan adjustment on synthetic grades."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from uuid import uuid4


def key():
    return str(uuid4())


def exercise(engine, db):
    def call(op, command, *, fail=False):
        proc = subprocess.run([engine, db, op], input=json.dumps(command).encode(),
                              capture_output=True, timeout=15)
        assert bool(proc.returncode) == fail, (op, proc.returncode, proc.stderr)
        return proc.stderr.decode() if fail else json.loads(proc.stdout)

    def run(op, req=None, fail=False, **args):
        return call("run", dict(request=req or key(), command=dict(op=op, **args)), fail=fail)

    def query(op, **args):
        return call("query", dict(op=op, book=book, **args))

    book, source = key(), key()
    for id_, content in [(book, dict(kind="book")), (source, dict(kind="note", text="x+0=x"))]:
        run("apply", change=dict(op="create", id=id_, book=book, title="Study", content=content))

    def question(topic, requires=None):
        return run("create_activity", activity=dict(
            source=source, rev=1, topic=topic, requires=requires, prompt="x+0=?",
            explanation="Additive identity", exercise=dict(kind="fill", accepted=["x"]),
        ))["id"]

    diagnostic, remedial = question("A"), question("B")
    question("G", "A")
    question("G", "B")
    first = run("set_learning_goal", book=book, goal="G", expected=None)["revision"]
    assert query("learning_adjustment_preview")["adjustment"] is None
    run("submit", activity=remedial, reply="bad")
    invalid = query("learning_adjustment_preview")["adjustment"]["digest"]
    evidence = key()
    run("submit", req=evidence, activity=remedial, reply="bad")
    preview = query("learning_adjustment_preview")
    change = preview["adjustment"]["change"]
    assert change["before"]["activity"] == diagnostic
    assert change["after"]["activity"] == remedial and change["reason"] == "repair_before_diagnose"
    assert change["unresolved_event"] == evidence
    assert query("learning_path", goal="G")["next"] == change["before"]
    before = query("progress")

    def accept(digest, req=None, fail=False):
        return run("apply_learning_adjustment", req=req, fail=fail,
                   book=book, expected=first, digest=digest)

    assert "evidence changed" in accept(invalid, fail=True)
    assert query("learning_plan_history")["items"][0]["revision"] == first
    receipt = accept(preview["adjustment"]["digest"], req=(approval := key()))
    assert accept(preview["adjustment"]["digest"], req=approval) == receipt
    assert set(receipt) == {"op", "book", "revision"}
    journal = call("query", dict(op="timeline"))
    assert [e["result"] for e in journal if e["request"] == approval] == [receipt]
    accept(preview["adjustment"]["digest"], fail=True)
    assert query("learning_path", goal="G")["next"] == change["after"]
    assert query("learning_plan_history")["items"][0]["basis"]["adjustment"] == change
    assert query("progress") == before
    restore = run("restore_learning_plan", book=book, expected=approval, revision=first)
    assert restore["revision"] != approval
    assert query("learning_path", goal="G")["next"] == change["before"]
    assert query("progress") == before
    print("PASS actual CLI: before/after evidence, stale rejection, persisted approval/replay, restore without grade changes")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(sys.argv[1]).resolve(), Path(tmp) / "adjustment.sqlite")
