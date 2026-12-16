"""Compare offline CLI and Workbench's authenticated query route on disposable data."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from uuid import uuid4

from test_workbench_layout import credentials, expect, profile, workbench


def check(cli, host):
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp).resolve()
        db = root / "experiments.db"
        env = profile(root / "profile")
        book = str(uuid4())
        change = dict(op="create", id=book, book=book, title="Math", content=dict(kind="book"))
        create = dict(request=str(uuid4()), command=dict(op="apply", change=change))
        subprocess.check_output([cli, db, "run"], input=json.dumps(create).encode(),
                                env=env, timeout=15)
        examples = [
            ("tangent", dict(at=2, min=0, max=3, steps=6), "slope", 4),
            ("tangent", dict(at=1, min=0, max=3, steps=6), "slope", 2),
            ("integral", dict(min=0, max=3, steps=3), "absolute_error", 0.5),
            ("integral", dict(min=0, max=3, steps=6), "absolute_error", 0.125),
            ("limit", dict(at=2, radius=1, steps=2), "pairs",
             [[[1, 1], [3, 9]], [[1.5, 2.25], [2.5, 6.25]]]),
        ]
        previous = []
        for kind, args, field, expected in examples:
            payload = dict(op="math_experiment", coefficients=[0, 0, 1],
                           experiment=dict(kind=kind, **args))
            result = json.loads(subprocess.check_output(
                [cli, db, "query"], input=json.dumps(payload).encode(), env=env, timeout=15
            ))
            assert result[field] == expected, (payload, result)
            previous.append((payload, result))
        print("PASS CLI: moving tangent, trapezoid convergence and two-sided limit")
        with workbench(host, db, env) as session:
            headers = credentials(session)
            for payload, expected in previous:
                assert expect("query", payload, headers) == expected, payload
        print("PASS Workbench HTTP: all five results match offline CLI")


if __name__ == "__main__":
    check(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
