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
LONG_QUERY = "从函数连续性到极限再到导数和定积分的几何意义"
MIXED_QUERY = "计算 derivative 导数"


def write_notes(folder, count, seed, *, matrix=False):
    rng = random.Random(seed)
    digest = hashlib.sha256()
    for i in range(count):
        name = f"{i}.md"
        topic = TOPICS[rng.getrandbits(3)]
        # Every note matches the query and has one predictable outgoing link.
        text = f"数学 {i} [[{(i + 1) % count}]]\n" + f"{topic}与变化率" * 100
        if matrix:
            if i % 5 == 0:
                text += "\n" + LONG_QUERY
            if i % 7 == 0:
                text += "\n" + MIXED_QUERY
        data = text.encode("utf8")
        (folder / name).write_bytes(data)
        digest.update(name.encode("utf8") + b"\0" + data + b"\0")
    return digest.hexdigest()


def measure(binary, db, *args, body=None):
    encoded = json.dumps(body).encode("utf8")
    start = time.perf_counter_ns()
    data = subprocess.check_output([binary, db, *args], input=encoded)
    elapsed_ms = (time.perf_counter_ns() - start) / 1_000_000
    return elapsed_ms, json.loads(data)


def search_matrix(binary, db, book, imports, seed, *, against=None):
    """Check membership, not just row counts. Keep the original single-query baseline separate."""
    by_index = {int(Path(item["path"]).stem): item["id"] for item in imports}
    all_ids = set(by_index.values())
    if len(all_ids) != len(imports) or set(by_index) != set(range(len(imports))):
        raise RuntimeError("vault did not import distinct notes")

    def every(n):
        return {uid for i, uid in by_index.items() if i % n == 0}

    other = str(uuid.uuid5(uuid.UUID(book), "other"))
    cases = {
        "frequent": (QUERY, None, all_ids),
        "rare": ("数学 0 [[", None, {by_index[0]}),
        "missing": ("未收录文献", None, set()),
        "short": ("变", None, all_ids),
        "long": (LONG_QUERY, None, every(5)),
        "mixed": (MIXED_QUERY, None, every(7)),
        "scoped": (MIXED_QUERY, book, every(7)),
        "other_book": (QUERY, other, set()),
    }
    rng = random.Random(seed)
    samples = {name: [] for name in cases}
    baseline = {name: [] for name in cases}
    order = list(cases)
    for index in range(QUERY_RUNS):
        rng.shuffle(order)
        for name in order:
            text, scope, allowed = cases[name]
            body = dict(op="search", text=text, book=scope)
            # Alternate which executable sees a given query first. This is
            # only for read-compatible builds on the same disposable schema.
            if against and index % 2 == 0:
                old_ms, old_hits = measure(against, db, "query", body=body)
            elapsed, hits = measure(binary, db, "query", body=body)
            if against:
                if index % 2:
                    old_ms, old_hits = measure(against, db, "query", body=body)
                if hits != old_hits:
                    raise RuntimeError(f"{name}: the two builds disagree")
                baseline[name].append(old_ms)
            ids = {hit["id"] for hit in hits}
            if (len(hits) != min(SEARCH_LIMIT, len(allowed)) or len(ids) != len(hits)
                    or not ids <= allowed or any(hit["book"] != book for hit in hits)):
                raise RuntimeError(f"{name}: unexpected search results")
            samples[name].append(elapsed)
    return {
        name: dict(
            text=cases[name][0], book=cases[name][1],
            expected_hits=min(SEARCH_LIMIT, len(cases[name][2])),
            p50_ms=statistics.median(values),
            p95_ms=sorted(values)[math.ceil(0.95 * len(values)) - 1],
            samples_ms=values,
            **({"baseline": dict(
                p50_ms=statistics.median(baseline[name]),
                p95_ms=sorted(baseline[name])[math.ceil(0.95 * QUERY_RUNS) - 1],
                samples_ms=baseline[name],
            )} if against else {}),
        )
        for name, values in samples.items()
    }


def benchmark(binary, count, seed, *, matrix=False, against=None):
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

        fixture_sha256 = write_notes(vault, count, seed, matrix=matrix)
        ingestion, rows = measure(binary, db, "vault", book, vault)
        if len(rows) != count:
            raise RuntimeError(f"expected {count} imported notes, got {len(rows)}")

        if matrix:
            series = search_matrix(binary, db, book, rows, seed, against=against)
            samples = series["frequent"]["samples_ms"]
        else:
            samples = []
            expected = min(SEARCH_LIMIT, count)
            for _ in range(QUERY_RUNS):
                ms, rows = measure(binary, db, "query", body=dict(op="search", text=QUERY))
                if len(rows) != expected:
                    raise RuntimeError(f"expected {expected} search hits, got {len(rows)}")
                samples.append(ms)

        result = dict(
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
        if matrix:
            result["matrix"] = series
            result["measurement"]["search_cache"] = (
                "seeded interleaved queries; operating-system cache state not controlled"
            )
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("count", type=int, nargs="?", default=1000)
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    parser.add_argument("--matrix", action="store_true",
                        help="use the extended corpus and eight seeded interleaved search cases")
    parser.add_argument("--against", type=Path,
                        help="compare matrix hits and latencies with a same-schema CLI")
    args = parser.parse_args()
    if args.count < 0:
        parser.error("count must be non-negative")
    if args.matrix and not args.count:
        parser.error("--matrix needs at least one note")
    if args.against and not args.matrix:
        parser.error("--against requires --matrix")
    print(json.dumps(benchmark(args.binary.resolve(), args.count, args.seed, matrix=args.matrix,
                               against=args.against.resolve(strict=True) if args.against else None)))


if __name__ == "__main__":
    main()
