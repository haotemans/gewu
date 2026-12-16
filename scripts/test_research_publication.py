"""Real CLI against synthetic local review receipts. No model call or credentials."""
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from uuid import uuid4

binary = Path(sys.argv[1]).resolve()
env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "TEMP") if k in os.environ}


def key():
    return str(uuid4())


def check_http_boundary(root, db, book, request, command, progress, desktop):
    registry = root / "devices.sqlite"
    token = subprocess.check_output([progress, registry, "issue", "desktop", "workspace"],
                                    env=env, timeout=15).decode().strip()
    limited = subprocess.check_output([progress, registry, "issue", "phone", "progress"],
                                      env=env, timeout=15).decode().strip()

    def post(path, payload, token, status):
        conn = http.client.HTTPConnection("127.0.0.1", 8790, timeout=2)
        try:
            conn.request("POST", "/v1/" + path, json.dumps(payload),
                                  {"Authorization": "Bearer " + token,
                                   "Content-Type": "application/json"})
            reply = conn.getresponse()
            data = reply.read()
            assert reply.status == status, (path, reply.status, data)
            return json.loads(data) if status == 200 else None
        finally:
            conn.close()

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 8790))  # Never use an already-running instance.
    with subprocess.Popen([binary, db, "serve"], env={**env, "GEWU_DEVICES": str(registry)}) as child:
        try:
            for _ in range(80):
                assert child.poll() is None, "isolated workspace server exited"
                try:
                    assert post("query", dict(op="get", id=book), token, 200)["id"] == book
                    break
                except ConnectionRefusedError:
                    time.sleep(0.05)
            else:
                raise AssertionError("isolated workspace server did not start")
            post("query", request, limited, 401)
            post("run", command, limited, 401)
            post("query", request, token, 403)
            post("run", command, token, 403)
            ordinary = key()
            change = dict(op="create", id=ordinary, book=book, title="server normal write",
                          content=dict(kind="note", text="ordinary authenticated write"))
            assert post("run", dict(request=key(), command=dict(op="apply", change=change)),
                        token, 200)["id"] == ordinary
            assert post("query", dict(op="get", id=ordinary), token, 200)["rev"] == 1
        finally:
            child.terminate()
            child.wait(timeout=10)

    from test_workbench_layout import credentials, expect, profile, workbench
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 8792))
    with workbench(desktop, db, profile(root / "workbench-profile")) as session:
        headers = credentials(session)
        expect("query", request, headers, 409)
        expect("run", command, headers, 409)
        assert expect("query", dict(op="get", id=book), headers)["id"] == book
    print("PASS real HTTP: workspace token 403, progress token 401, normal reads/writes intact, "
          "Workbench generic preview and write closed")


def exercise(root, endpoints):
    db = root / "research.sqlite"

    def cli(*args, body=None, fail=False):
        p = subprocess.run([binary, db, *args], env=env, capture_output=True,
                           input=json.dumps(body).encode(), timeout=20)
        assert bool(p.returncode) == fail, (args, p.returncode, p.stderr)
        return p.stderr.decode() if fail else json.loads(p.stdout)

    def query(op, **payload):
        return cli("query", body=dict(op=op, **payload))

    def apply(**change):
        return cli("run", body=dict(request=key(), command=dict(op="apply", change=change)))

    def note(book, text):
        doc = key()
        apply(op="create", id=doc, book=book, title="Notes", content=dict(kind="note", text=text))
        return doc

    b, other = key(), key()
    for book in (b, other):
        apply(op="create", id=book, book=book, title="Notebook", content=dict(kind="book"))
    seed = note(b, "Research plan")
    path = root / "article.txt"
    path.write_text("观察结果：重复实验支持甲。", encoding="utf8")
    paper = key()
    cli("import", key(), paper, b, path.name, path)
    cli("extract", paper)
    foreign = note(other, "Private source")
    citations = [dict(id=paper, rev=1, part=0, quote="重复实验支持甲")]
    title = "实验证据"
    response = "## 初步判断\n\n重复实验支持甲。"

    def completed_review(*, review=True, state="done", sources=citations, cross_book=False):
        # Synthesize only the already completed provider-side receipt. Both
        # preview and publication run on the production CLI, not a Python port.
        job = key()
        context = {"sources": sources, "global": cross_book}
        digest = query("context", book=b, context=context)["digest"]
        apply(op="create", id=job, book=b, title="Tutor",
              content=dict(kind="chat", prompt="Compare", response=response))
        with sqlite3.connect(db) as conn:
            body = dict(request=job, source=seed, revision=1, task=dict(
                role="dialogue", review=review, context=context, digest=digest))
            conn.execute("INSERT INTO jobs(id,body,state) VALUES(?,?,?)",
                         (job, json.dumps(body), state))
            conn.execute("INSERT INTO conversations VALUES(?,NULL,?,?,1)",
                         (job, seed, json.dumps(context)))
            conn.execute("UPDATE events SET request=?,actor='tutor',hash='ai' WHERE request=("
                         "SELECT request FROM versions WHERE id=? AND rev=1)", (job, job))
            conn.execute("UPDATE versions SET request=? WHERE id=? AND rev=1", (job, job))
            conn.execute("INSERT INTO agent_steps(job,attempt,step,input_hash,state) "
                         "VALUES(?,4,'reviewer','fixture','done')", (job,))
        return job

    def preview(chat, name=title, book=b, fail=False):
        return cli("query", fail=fail,
                   body=dict(op="research_note_preview", book=book, chat=chat, title=name))

    def approve(chat, digest, *, request=None, name=title, book=b, fail=False):
        return cli("run", fail=fail, body=dict(
            request=request or key(),
            command=dict(op="publish_research_note", book=book, chat=chat, title=name,
                         approval_digest=digest)))

    preview(completed_review(review=False), fail=True)
    preview(completed_review(state="paused"), fail=True)
    preview(completed_review(sources=[dict(id=foreign, rev=1)], cross_book=True), fail=True)
    stale_seed_job = completed_review()
    preview(stale_seed_job, book=other, fail=True)
    prepared = preview(stale_seed_job)
    claim = prepared["note"]
    assert claim["markdown"].startswith(response + "\n\n## 送审资料")
    assert claim["sources"] == [dict(id=paper, rev=1, part=0, title=path.name,
                                    text="重复实验支持甲")]
    assert claim["title"] == title and claim["book"] == b
    upper = len(query("timeline"))
    approve(stale_seed_job, "0" * 64, fail=True)
    assert "exact current" in approve(stale_seed_job, prepared["digest"], name="不同", fail=True)
    assert len(query("timeline")) == upper
    cli("query", body=dict(op="get", id=claim["id"]), fail=True)
    # Re-extraction may change indexed text at the same original revision.
    with sqlite3.connect(db) as conn:
        conn.execute("UPDATE extracted SET body='改写内容' WHERE doc=?", (paper,))
    approve(stale_seed_job, prepared["digest"], fail=True)
    cli("extract", paper)
    assert preview(stale_seed_job) == prepared

    approval = key()
    if endpoints:
        preview_input = dict(op="research_note_preview", book=b, chat=stale_seed_job, title=title)
        publish_input = dict(request=approval, command=dict(
            op="publish_research_note", book=b, chat=stale_seed_job, title=title,
            approval_digest=prepared["digest"]))
        check_http_boundary(root, db, b, preview_input, publish_input, *endpoints)
        # The approved HTTP request must not have created a receipt or a note.
        cli("query", body=dict(op="get", id=claim["id"]), fail=True)
        assert not any(e["request"] == approval for e in query("timeline"))
    receipt = approve(stale_seed_job, prepared["digest"], request=approval)
    assert receipt["id"] == claim["id"]
    assert receipt["rev"] == 1 and receipt["chat"] == stale_seed_job
    assert receipt["approval_digest"] == prepared["digest"]
    assert receipt["evidence_digest"] == claim["evidence_digest"]
    assert receipt["sources"] == [dict(id=paper, rev=1, part=0)]
    assert query("get", id=claim["id"])["content"] == dict(kind="note", text=claim["markdown"])
    assert approve(stale_seed_job, prepared["digest"], request=approval) == receipt
    approve(stale_seed_job, prepared["digest"], request=approval, name="不同", fail=True)
    approve(stale_seed_job, prepared["digest"], fail=True)
    event = [e for e in query("timeline") if e["request"] == approval]
    assert len(event) == 1 and event[0]["actor"] == "user" and event[0]["result"] == receipt

    other_job = completed_review()
    fresh = preview(other_job)
    # Two processes with distinct approval IDs must produce exactly one note.
    def race(_):
        try:
            return approve(other_job, fresh["digest"])
        except AssertionError as err:
            assert "already published" in str(err), str(err)
            return None
    with ThreadPoolExecutor(max_workers=2) as pool:
        winners = [r for r in pool.map(race, range(2)) if r is not None]
    assert len(winners) == 1 and winners[0]["id"] == fresh["note"]["id"]

    stale_job = completed_review()
    stale = preview(stale_job)
    apply(op="move", id=paper, rev=1, book=other)
    approve(stale_job, stale["digest"], fail=True)
    cli("query", body=dict(op="get", id=stale["note"]["id"]), fail=True)
    # An earlier successful request remains exactly replayable after changes.
    assert approve(stale_seed_job, prepared["digest"], request=approval) == receipt
    print("PASS real CLI: exact preview, stale/cross-book denial, receipt, replay, concurrent duplicate denial")


if __name__ == "__main__":
    if len(sys.argv) not in (2, 4):
        raise SystemExit("usage: test_research_publication.py ENGINE [PROGRESS WORKBENCH]")
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), [Path(p).resolve() for p in sys.argv[2:]])
