"""Measure GEWU CLI process latency on disposable, seeded offline data."""

import argparse
import hashlib
import json
import math
import platform
import random
import statistics
import subprocess
import tempfile
import time
import uuid
from pathlib import Path


DEFAULT_SEED = 20261215
QUERY = "变化率"
QUERY_RUNS = 20
SEARCH_LIMIT = 100
TOPICS = ("数列", "极限", "导数", "积分", "矩阵", "概率", "向量", "微分")


def write_notes(folder, count, seed):
    rng = random.Random(seed)
    digest = hashlib.sha256()
    for i in range(count):
        name = f"{i}.md"
        topic = TOPICS[rng.getrandbits(3)]
        # Every note matches the query and has one predictable outgoing link.
        data = (f"数学 {i} [[{(i + 1) % count}]]\n" + f"{topic}与变化率" * 100).encode("utf8")
        (folder / name).write_bytes(data)
        digest.update(name.encode("utf8") + b"\0" + data + b"\0")
    return digest.hexdigest()


def measure(binary, db, *args, body=None):
    encoded = json.dumps(body).encode("utf8")
    start = time.perf_counter_ns()
    data = subprocess.check_output([binary, db, *args], input=encoded)
    elapsed_ms = (time.perf_counter_ns() - start) / 1_000_000
    return elapsed_ms, json.loads(data)


def benchmark(binary, count, seed):
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        db = root / "bench.sqlite"
        vault = root / "vault"
        vault.mkdir()
        book = str(uuid.uuid5(uuid.NAMESPACE_OID, f"gewu-benchmark:{seed}"))
        request = str(uuid.uuid5(uuid.UUID(book), "create"))
        startup, _ = measure(
            binary, db, "run",
            body=dict(
                request=request,
                command=dict(op="apply", change=dict(
                    op="create", book=book, id=book, title="基准", content=dict(kind="book"),
                )),
            ),
        )

        fixture_sha256 = write_notes(vault, count, seed)
        ingestion, rows = measure(binary, db, "vault", book, vault)
        if len(rows) != count:
            raise RuntimeError(f"expected {count} imported notes, got {len(rows)}")

        samples = []
        expected = min(SEARCH_LIMIT, count)
        for _ in range(QUERY_RUNS):
            ms, rows = measure(binary, db, "query", body=dict(op="search", text=QUERY))
            if len(rows) != expected:
                raise RuntimeError(f"expected {expected} search hits, got {len(rows)}")
            samples.append(ms)

        return dict(
            notes=count,
            startup_ms=startup,
            ingestion_ms=ingestion,
            query_p50_ms=statistics.median(samples),
            query_p95_ms=sorted(samples)[math.ceil(0.95 * len(samples)) - 1],
            database_bytes=db.stat().st_size,
            seed=seed,
            fixture_sha256=fixture_sha256,
            query=QUERY,
            query_samples_ms=samples,
            measurement=dict(
                clock="wall",
                scope="external CLI subprocess, including process startup and output capture",
                startup="first CLI call, including new database and notebook creation",
                search_cache="repeated query; operating-system cache state not controlled",
                p95="nearest rank",
                os=platform.system(),
                machine=platform.machine(),
                python=platform.python_version(),
            ),
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("count", type=int, nargs="?", default=1000)
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    args = parser.parse_args()
    if args.count < 0:
        parser.error("count must be non-negative")
    print(json.dumps(benchmark(args.binary.resolve(), args.count, args.seed)))


if __name__ == "__main__":
    main()
