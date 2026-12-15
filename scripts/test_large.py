"""Optional large-workspace test. Allow 4 GiB temporary disk and several minutes."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import uuid

exe = Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    original, output = root/"original.bin", root/"output.bin"
    book, doc = str(uuid.uuid4()), str(uuid.uuid4())
    with original.open("wb") as f:
        f.write(b"begin")
        f.seek(513*1024*1024)
        f.write(b"end")

    def run(*args, data=None, db="db"):
        raw=subprocess.check_output([exe, root/db, *args],input=json.dumps(data).encode(),
                                    env={**os.environ,"GEWU_BACKUP_PASSWORD":"local-only-large-test"})
        return json.loads(raw) if raw else None

    run("run", data=dict(request=str(uuid.uuid4()),command=dict(op="apply",change=dict(
        op="create",id=book,book=book,title="Large",content=dict(kind="book")))))
    run("import", str(uuid.uuid4()),doc,book,"input.bin",original)
    print("PASS large import",flush=True)
    receipt=run("incremental",root/"repository")
    assert receipt["blocks"]>512
    print("PASS large snapshot",receipt["blocks"],receipt["written"],flush=True)
    run("restore-incremental",receipt["manifest"],db="restored")
    run("export",doc,output,db="restored")
    with original.open("rb") as src, output.open("rb") as copy:
        assert hashlib.file_digest(src,"sha256").digest()==hashlib.file_digest(copy,"sha256").digest()
    print("PASS large restore and digest")
