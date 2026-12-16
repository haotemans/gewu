#!/usr/bin/env python3
"""Exercise the exact local Workbench bridge used by the desktop learning panel.

Serial: this starts the real 127.0.0.1:8792 host on disposable databases.
The CLI creates synthetic documents and simulates a second local writer.
"""

from pathlib import Path
import sys
import tempfile

from test_workbench_layout import CLIENT, cli, credentials, expect, fresh, profile, workbench


def exercise(host, engine, root):
    env = profile(root)
    db = root / "adjustment.sqlite"

    def run(op, **fields):
        return cli(engine, db, env, "run", payload={
            "request": fresh(), "command": {"op": op, **fields},
        })

    book, other, source, other_source = fresh(), fresh(), fresh(), fresh()
    for item, scope, content in (
        (book, book, {"kind": "book"}), (other, other, {"kind": "book"}),
        (source, book, {"kind": "note", "text": "Synthetic worksheet"}),
        (other_source, other, {"kind": "note", "text": "Another synthetic worksheet"}),
    ):
        run("apply", change={"op": "create", "id": item, "book": scope,
                             "title": "Worksheet", "content": content})

    def question(topic, requires=None, document=source):
        return run("create_activity", activity={
            "source": document, "rev": 1, "topic": topic, "requires": requires,
            "prompt": "2+2=?", "explanation": "This is four",
            "exercise": {"kind": "fill", "accepted": ["4"]},
        })["id"]

    # Pinned ordering makes the baseline diagnose A; B has an independent failure.
    diagnostic, remedial = question("A"), question("B")
    question("G", "A")
    question("G", "B")
    initial = run("set_learning_goal", book=book, goal="G", expected=None)["revision"]
    question("A", document=other_source)
    other_remedial = question("B", document=other_source)
    question("G", "A", document=other_source)
    question("G", "B", document=other_source)
    other_revision = run("set_learning_goal", book=other, goal="G", expected=None)["revision"]
    run("submit", activity=other_remedial, reply="wrong")
    confirm_id = fresh()

    with workbench(host, db, env) as session:
        h = credentials(session)
        assert expect("status", {}, CLIENT)["learning_adjustment"] is True

        def q(op, scope=book, **fields):
            return expect("query", {"op": op, "book": scope, **fields}, h)

        def preview():
            return q("learning_adjustment_preview")

        def offer(cid, version, digest, scope=book):
            return {"request": cid, "command": {
                "op": "apply_learning_adjustment", "book": scope, "expected": version, "digest": digest,
            }}

        assert preview() == {
            "book": book, "revision": initial, "goal": "G", "status": "unavailable", "adjustment": None,
        }
        # No existing caller has been silently upgraded to the new scope.
        expect("query", {"op": "learning_adjustment_preview", "book": book}, CLIENT, 412)
        assert expect("query", {"op": "learning_path", "book": book, "goal": "G"}, CLIENT)["next"]["activity"] == diagnostic
        run("submit", activity=remedial, reply="wrong")
        prior = preview()
        assert prior["status"] == "available"
        change = prior["adjustment"]["change"]
        assert change["before"]["activity"] == diagnostic and change["after"]["activity"] == remedial
        assert q("learning_plan_history")["items"][0]["revision"] == initial
        assert q("learning_path", goal="G")["next"]["activity"] == diagnostic

        new_request = offer(confirm_id, initial, prior["adjustment"]["digest"])
        expect("run", new_request, CLIENT, 412)
        expect("run", new_request, credentials(fresh()), 412)
        expect("run", new_request, {"x-gewu-session": session}, 403)
        expect("run", new_request, {**h, "origin": "https://untrusted.invalid"}, 403)
        expect("run", new_request, {**h, "x-forwarded-for": "127.0.0.1"}, 403)
        expect("run", new_request, {**h, "host": "untrusted.invalid"}, 403)
        assert q("learning_goal")["revision"] == initial

        run("submit", activity=remedial, reply="still wrong")
        fresh_preview = preview()
        assert fresh_preview["adjustment"]["digest"] != prior["adjustment"]["digest"]
        expect("run", new_request, h, 409)
        assert q("learning_adjustment_preview", other)["status"] == "available"
        expect("run", offer(fresh(), other_revision, fresh_preview["adjustment"]["digest"], other), h, 409)
        assert q("learning_goal", other)["revision"] == other_revision
        assert [v["revision"] for v in q("learning_plan_history")["items"]] == [initial]

        confirm = offer(confirm_id, initial, fresh_preview["adjustment"]["digest"])
        grades = q("progress")
        receipt = expect("run", confirm, h)
        assert receipt == {"op": "apply_learning_adjustment", "book": book, "revision": confirm_id}
        assert expect("run", confirm, h) == receipt
        expect("run", {**confirm, "request": fresh()}, h, 409)
        assert preview() == {
            "book": book, "revision": confirm_id, "goal": "G", "status": "already_applied", "adjustment": None,
        }
        assert q("learning_path", goal="G")["next"]["activity"] == remedial
        assert q("progress") == grades
        assert len(q("learning_plan_history")["items"]) == 2

    with workbench(host, db, env) as restarted:
        h = credentials(restarted)
        expect("query", {"op": "learning_adjustment_preview", "book": book}, credentials(session), 412)
        assert q("learning_adjustment_preview")["status"] == "already_applied"
        assert q("learning_path", goal="G")["next"]["activity"] == remedial
        restore_id = fresh()
        restored = expect("run", {"request": restore_id, "command": {
            "op": "restore_learning_plan", "book": book, "expected": confirm_id, "revision": initial,
        }}, h)
        assert restored["revision"] == restore_id
        assert q("learning_adjustment_preview")["status"] == "available"
        assert q("learning_path", goal="G")["next"]["activity"] == diagnostic
        assert q("progress") == grades
        # A newly reviewed request is needed even if the same exercise is offered after rollback.
        expect("run", {**confirm, "request": fresh()}, h, 409)
        assert len(q("learning_plan_history")["items"]) == 3
    print("PASS Workbench adjustment: session/origin, read-only comparison, stale evidence and revision, "
          "no cross-book write, exact replay, restart and ungraded restore")


if __name__ == "__main__":
    binary, cli_binary = (Path(arg).resolve() for arg in sys.argv[1:3])
    with tempfile.TemporaryDirectory(prefix="gewu-workbench-adjustment-") as directory:
        exercise(binary, cli_binary, Path(directory))
