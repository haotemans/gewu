"""Exercise Studio through separate offline CLI processes on a disposable library."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from uuid import uuid4

from test_workbench_layout import credentials, expect, profile, workbench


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

    read_goal = dict(op="learning_goal", book=book)
    assert call("query", **read_goal) == dict(book=book, goal=None, revision=None)
    goal_rev = uid()
    save = dict(request=goal_rev, book=book, goal="进阶", expected=None)
    receipt = write("set_learning_goal", **save)
    assert receipt["revision"] == goal_rev and receipt == write("set_learning_goal", **save)

    def plan():
        saved = call("query", **read_goal)
        assert saved == dict(book=book, goal="进阶", revision=goal_rev)
        return call("query", op="learning_path", book=book, goal=saved["goal"])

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

    if len(sys.argv) > 2:
        host = Path(sys.argv[2]).resolve()
        workspace = db.resolve()
        env = profile(Path(root) / "host-profile")
        with workbench(host, workspace, env) as session:
            headers = credentials(session)
            saved = expect("query", read_goal, headers)
            assert saved["revision"] == goal_rev and saved["goal"] == "进阶"
            request = dict(op="learning_path", book=book, goal=saved["goal"])
            first = expect("query", request, headers)
            assert first["next"]["activity"] == goal
            exercise = expect("query", dict(op="activity", id=goal), headers)
            assert exercise["topic"] == "进阶"
            answer = dict(request=uid(), command=dict(op="submit", activity=goal, reply="x"))
            recorded = expect("run", answer, headers)
            assert recorded["correct"]
            assert expect("run", answer, headers) == recorded
            continued = expect("query", request, headers)
            assert continued["next"]["activity"] == goal
            assert continued["next"]["reason"] == "reinforce"
            assert continued["steps"][-1]["attempts"] == 1
            clear = dict(request=uid(), command=dict(op="clear_learning_goal", book=book, expected=goal_rev))
            expect("run", clear, headers)
            update = dict(request=uid(), command=dict(op="set_learning_goal", book=book, goal="基础", expected=goal_rev))
            expect("run", update, headers, status=409)
            assert expect("query", read_goal, headers) == dict(book=book, goal=None, revision=clear["request"])
            update["command"]["expected"] = clear["request"]
            expect("run", update, headers)
            other_book = uid()
            expect("run", dict(request=uid(), command=dict(op="apply", change=dict(
                op="create", id=other_book, book=other_book, title="另一册", content={"kind": "book"},
            ))), headers)
            history = dict(op="learning_plan_history", book=book)
            versions = expect("query", history, headers)["items"]
            assert [v["revision"] for v in versions] == [update["request"], clear["request"], goal_rev]
            assert versions[0]["previous"] == dict(goal=None, revision=clear["request"])
            assert versions[-1]["basis"]["next"]["reason"] == "diagnose"
            assert expect("query", {**history, "book": other_book}, headers)["items"] == []
            restore = dict(request=uid(), command=dict(
                op="restore_learning_plan", book=book, expected=goal_rev, revision=goal_rev,
            ))
            expect("run", restore, headers, status=409)
            restore["command"]["expected"] = update["request"]
            expect("run", {**restore, "command": {**restore["command"], "book": other_book}}, headers, status=409)
            assert expect("query", history, headers)["items"] == versions
            restored = expect("run", restore, headers)
            assert restored == dict(book=book, revision=restore["request"], op="restore_learning_plan")
            assert expect("run", restore, headers) == restored
        assert call("query", **read_goal) == dict(book=book, goal="进阶", revision=restore["request"])
        with workbench(host, workspace, env) as session:
            headers = credentials(session)
            versions = expect("query", history, headers)["items"]
            assert len(versions) == 4
            active = versions[0]
            assert active["reason"] == "restore" and active["restored_from"] == goal_rev
            assert active["previous"] == dict(goal="基础", revision=update["request"])
            assert active["basis"]["evidence"] == [
                dict(event=answer["request"], activity=goal, correct=True)]
            assert active["basis"]["next"]["reason"] == "reinforce"
            assert expect("query", request, headers)["steps"][-1]["attempts"] == 1
            assert expect("query", dict(op="progress", book=book), headers)["attempts"] == 5

            # Editing the versioned source makes a previous plan unexecutable.
            # Clearing is still possible, but restore must reject without mutation.
            write("apply", change=dict(op="edit", id=source, rev=1, text="已改变"))
            cleared = write("clear_learning_goal", book=book, expected=restore["request"])
            stale = dict(request=uid(), command={**restore["command"], "expected": cleared["revision"]})
            expect("run", stale, headers, status=409)
            assert expect("query", read_goal, headers) == dict(book=book, goal=None, revision=cleared["revision"])
            assert len(expect("query", history, headers)["items"]) == 5
        print("PASS Workbench HTTP: persisted revision history, stale and cross-book rejection, safe restore after restart, no attempt rollback")
