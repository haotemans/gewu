"""Wall-clock CLI latency including process startup, on a disposable offline vault."""
from pathlib import Path
import json, statistics, subprocess, sys, tempfile, time, uuid

binary = Path(sys.argv[1]).resolve()
count = int(sys.argv[2]) if len(sys.argv)>2 else 1000
with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    db = root / "bench.sqlite"
    book = str(uuid.uuid4())
    def measure(*args, body=None):
        start = time.perf_counter()
        data = subprocess.check_output([binary, db, *args], input=json.dumps(body).encode())
        return (time.perf_counter()-start)*1000, json.loads(data)
    startup,_ = measure("run",body=dict(request=str(uuid.uuid4()),command=dict(op="apply",change=dict(op="create",book=book,id=book,title="基准",content=dict(kind="book")))))
    for i in range(count):
        (root / f"{i}.md").write_text(f"数学 {i} [[{i+1}]]\n" + "导数与变化率"*100,encoding="utf8")
    ingestion,rows = measure("vault",book,root)
    assert len(rows)==count
    samples = []
    for i in range(20):
        ms,rows=measure("query",body=dict(op="search",text="变化率"))
        assert len(rows)==min(100,count)
        samples.append(ms)
    print(json.dumps(dict(notes=count, startup_ms=startup, ingestion_ms=ingestion,
                          query_p50_ms=statistics.median(samples),query_p95_ms=sorted(samples)[18],
                          database_bytes=db.stat().st_size)))
