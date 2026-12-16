"""Local-only CLI review lifecycle. No provider credentials are inherited."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from uuid import uuid4

binary = Path(sys.argv[1]).resolve()
env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "TEMP") if k in os.environ}


def run(*args, body=None, fail=False):
    p = subprocess.run([binary, db, *args], env=env, capture_output=True,
                       input=json.dumps(body).encode(), timeout=20)
    assert bool(p.returncode) == fail, (args, p.returncode, p.stderr)
    if fail:
        return p.stderr
    return json.loads(p.stdout) if p.stdout.strip() else None


with tempfile.TemporaryDirectory() as tmp:
    db = Path(tmp) / "review.sqlite"
    book, note, job = (str(uuid4()) for _ in range(3))
    for key, content in [(book, {"kind": "book"}), (note, {"kind": "note", "text": "test"})]:
        change = dict(op="create", id=key, book=book, title="fixture", content=content)
        run("run", body=dict(request=str(uuid4()), command=dict(op="apply", change=change)))
    context = dict(sources=[dict(id=note, rev=1)])
    digest = run("query", body=dict(op="context", book=book, context=context))["digest"]
    task = dict(role="dialogue", review=True, context=context, digest=digest)
    run("enqueue", body=dict(request=job, source=note, revision=1, provider="openai",
                             model="fixture", prompt="test", task=task, allow_cloud=True))
    run("pause", job)
    assert run("jobs")[0]["state"] == "paused"
    run("work", job, fail=True)
    assert run("job-steps", job) == []
    run("resume", job)
    # Key lookup fails before any HTTP transmission. Even a failed preflight
    # conservatively consumes a dispatch slot (not proof of a billed call).
    assert b"NotConfigured" in run("work", job, fail=True)
    assert run("jobs")[0]["state"] == "failed"
    steps = run("job-steps", job)
    assert len(steps) == 1 and steps[0]["state"] == "interrupted"
    assert steps[0]["step"] == "planner" and "output" not in steps[0]
    run("reset", job, fail=True)
    run("retry-review", job, fail=True)
    run("retry-review", job, "--accept-possible-charge")
    assert run("job-steps", job)[0]["state"] == "uncertain"
    assert run("jobs")[0]["state"] == "queued"
    run("cancel", job)
    run("retry-review", job, "--accept-possible-charge", fail=True)
    assert run("jobs")[0]["state"] == "cancelled"
    # A cancelled attempt has an end time but cannot claim a known provider
    # outcome. Each CLI call reopens the local database independently.
    other = str(uuid4())
    run("enqueue", body=dict(request=other, source=note, revision=1, provider="openai",
                             model="fixture", prompt="test", task=task, allow_cloud=True))
    assert b"NotConfigured" in run("work", other, fail=True)
    assert run("job-steps", other)[0]["state"] == "interrupted"
    run("cancel", other)
    stopped = run("job-steps", other)
    assert len(stopped) == 1 and stopped[0]["state"] == "uncertain"
    assert isinstance(stopped[0]["ended"], int) and "output" not in stopped[0]
    for op in ("work", "resume", "reset"):
        run(op, other, fail=True)
    run("retry-review", other, "--accept-possible-charge", fail=True)
    assert run("jobs")[0]["state"] == "cancelled"
    print("PASS: queued pause, resume, no-key dispatch guard, explicit retry and terminal cancellation")
