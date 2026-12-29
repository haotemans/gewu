"""Linux smoke test. All drive programs are isolated fixtures, never real accounts."""
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from uuid import uuid4

sys.dont_write_bytecode = True
from test_pdf_citation import make_pdf, extract_pages

BIN = Path(sys.argv[1]).resolve()
ENGINE = BIN / "gewu-engine"
PROGRESS = BIN / "gewu-progress"
MOCK = r"""
from pathlib import Path
import json, os, shutil, sys
assert not any(os.getenv(k) for k in ("GEWU_BACKUP_PASSWORD", "OPENAI_API_KEY",
                                     "DEEPSEEK_API_KEY", "GEMINI_API_KEY", "SENSENOVA_API_KEY", "GEWU_DEVICES"))
a = sys.argv[1:]
store = Path(os.environ["MOCK_STORAGE"])
cli = Path(sys.argv[0]).name
if a == ["download","--help"]:
    print("--fid <fid> --output-dir <dir>")
    sys.exit()
if "upload" in a or "+upload" in a or "create_file" in a:
    src = next(Path(p) for p in a if p.startswith("./"))
    assert src.read_bytes().startswith(b"GEWU-01")
    if cli == "bdpan":
        assert a == ["upload",str("./"+src.name),src.name,"--json"]
    elif cli == "lark-cli":
        assert a[:3] == ["drive","+upload","--file"]
    elif cli == "gwscli":
        assert a[:3] == ["drive","create_file","--filePath"]
    else:
        assert cli == "quarkclouddrive" and a[0] == "upload"
    shutil.copyfile(src,store)
    if cli=="quarkclouddrive":
        print(json.dumps({"action":"upload","type":"progress","code":0}))
        print(json.dumps({"action":"upload","type":"result","code":0,"data":{"fids":["testID"]}}))
    elif cli=="bdpan":
        print(json.dumps({"code":0,"data":{"remote":src.name}}))
    elif cli=="lark-cli":
        print(json.dumps({"ok":True,"data":{"file_token":"testID"}}))
    else:
        print(json.dumps({"id":"testID"}))
else:
    if cli=="quarkclouddrive":
        assert a==["download","--fid","testID","--output-dir","."]
        shutil.copyfile(store,"cloud-name.gewu")
    else:
        assert "./snapshot.gewu" in a
        assert "testID" in a or (cli=="bdpan" and a[1].endswith(".gewu"))
        shutil.copyfile(store,"snapshot.gewu")
        if os.environ.get("MOCK_MISMATCH"):
            with open("snapshot.gewu","ab") as downloaded:
                downloaded.write(b"corrupt")
"""

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    for name in ["quarkclouddrive", "bdpan", "lark-cli", "gwscli"]:
        tool = root / name
        tool.write_text("#!" + sys.executable + "\n" + MOCK)
        tool.chmod(0o700)
    registry = root / "devices.sqlite"
    env = dict(PATH=tmp, GEWU_DEVICES=str(registry),
               MOCK_STORAGE=str(root / "remote"), GEWU_BACKUP_PASSWORD="test-password-only",
               OPENAI_API_KEY="must-not-leak", DEEPSEEK_API_KEY="must-not-leak",
               GEMINI_API_KEY="must-not-leak", SENSENOVA_API_KEY="must-not-leak")
    db = root / "本地 记录.sqlite"

    def run(*args, data=None):
        return subprocess.check_output(args, env=env, input=json.dumps(data).encode(),
                                       timeout=30).decode().strip()

    book = str(uuid4())
    create = dict(op="create", title="数学", id=book, book=book, content=dict(kind="book"))
    req = dict(request=str(uuid4()), command=dict(op="apply", change=create))
    run(ENGINE, db, "run", data=req)
    for provider in ["quark", "baidu", "google", "lark"]:
        copy = root / (provider + ".sqlite")
        receipt=json.loads(run(ENGINE,db,"push-verified",provider))
        assert receipt["verified"] and len(receipt["sha256"]) == 64
        run(ENGINE, copy, "pull", provider, receipt["remote_id"])
        doc = json.loads(run(ENGINE, copy, "query", data=dict(op="get", id=book)))
        assert doc["title"] == "数学"
    print("PASS: four simulated encrypted CLI round trips", flush=True)

    failure = subprocess.run([ENGINE, db, "push-verified", "google"],
        env={**env, "MOCK_MISMATCH":"yes"},capture_output=True,timeout=30)
    assert failure.returncode and b"snapshots differ" in failure.stderr and not failure.stdout
    print("PASS: download mismatch cannot be reported as verified",flush=True)
    token = run(PROGRESS, registry, "issue", "desktop", "workspace")
    limited = run(PROGRESS, registry, "issue", "phone", "progress")
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def status(key):
        req = urllib.request.Request("http://127.0.0.1:8790/v1/query",
            data=json.dumps(dict(op="get", id=book)).encode(),
            headers={"Authorization":"Bearer " + key, "Content-Type":"application/json"})
        try:
            with client.open(req, timeout=2) as response:
                assert json.load(response)["title"] == "数学"
                return response.status
        except urllib.error.HTTPError as exc:
            return exc.code

    server = subprocess.Popen([ENGINE, db, "serve"], env=env)
    try:
        for _ in range(80):
            assert server.poll() is None
            try:
                assert status(token) == 200
                break
            except urllib.error.URLError:
                time.sleep(.05)
        else:
            raise RuntimeError("server did not start")
        assert status(limited) == 401
        env["GEWU_WORKSPACE_TOKEN"] = token
        peer = root / "second.sqlite"
        run(ENGINE, peer, "run", data=req)
        note = str(uuid4())

        def apply(path, change):
            return run(ENGINE, path, "run", data=dict(request=str(uuid4()), command=dict(op="apply",change=change)))

        def sync():
            return json.loads(run(ENGINE,peer,"sync-note",note,"http://127.0.0.1:8790"))

        def events(key, cursor):
            req = urllib.request.Request("http://127.0.0.1:8790/v1/events",
                headers={"Authorization": "Bearer " + key, "Last-Event-ID": str(cursor)})
            return client.open(req, timeout=5)

        def receive(stream):
            while line := stream.readline():
                if line.startswith(b"data:"):
                    return json.loads(line[5:])
            raise AssertionError("unexpected end of event stream")

        try:
            events(limited, 0)
            raise AssertionError("progress credential accessed workspace events")
        except urllib.error.HTTPError as exc:
            assert exc.code == 401
        cursor = json.loads(run(ENGINE, db, "query", data=dict(op="timeline")))[-1]["seq"]
        with events(token, cursor) as stream:
            apply(db, dict(op="create", book=book, id=note, title="测试",content=dict(kind="note",text="旧")))
            row = receive(stream)
            assert row["seq"] > cursor and row["result"]["id"] == note
        with events(token, cursor) as stream:
            assert receive(stream) == row
        print("PASS: authenticated event stream sees CLI writes and resumes by sequence")
        sync()
        apply(db, dict(op="edit",id=note,rev=1,text="云"))
        apply(peer,dict(op="edit",id=note,rev=1,text="本机"))
        conflict = sync()
        assert conflict["state"] == "pending"
        assert sync()["proposal"] == conflict["proposal"]
        run(ENGINE,peer,"run",data=dict(request=str(uuid4()),command=dict(op="resolve",proposal=conflict["proposal"],text="复判")))
        assert sync()["state"] == "synced"
        assert json.loads(run(ENGINE,db,"query",data=dict(op="get",id=note)))["content"]["text"] == "复判"
        print("PASS: two workspaces, overlapping edits, manual verdict, resync")
        def collection(kind):
            return json.loads(run(ENGINE, peer, "sync-collection", book, kind, "http://127.0.0.1:8790"))

        def documents(path):
            return json.loads(run(ENGINE, path, "query", data=dict(op="search")))

        private = str(uuid4())
        apply(peer, dict(op="create", book=private, id=private, title="private", content=dict(kind="book")))
        chat = str(uuid4())
        for path, message in [(peer,"one"),(db,"two")]:
            apply(path, dict(op="create",book=book,id=chat,title="chat",
                             content=dict(kind="chat",prompt="q",response=message)))
        large = root / "large.bin"
        large.write_bytes(bytes(range(256))*4100)
        file_id = str(uuid4())
        run(ENGINE, peer, "import", str(uuid4()), file_id, book, "large", large)
        run(ENGINE, peer, "import", str(uuid4()), str(uuid4()), private, "private", large)
        # Stop after two v1 requests, then reconnect with a different process.
        # Only the first chunk (probe) and the final tail need to be resent.
        raw = large.read_bytes()
        chunk = 512 * 1024
        entry = dict(origin=file_id, local=file_id, title="large", size=len(raw),
                     hash=hashlib.sha256(raw).hexdigest())

        def stage(offset, key):
            body = dict(op="write", book=book, kind="files", entry=entry, offset=offset,
                        data=base64.b64encode(raw[offset:offset + chunk]).decode())
            request = urllib.request.Request("http://127.0.0.1:8790/v1/collection",
                data=json.dumps(body).encode(),
                headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
            with client.open(request, timeout=5) as response:
                return json.load(response)

        assert stage(0, token) == {"next": chunk}
        assert stage(chunk, token) == {"next": 2 * chunk}
        assert stage(chunk, token) == {"next": 2 * chunk}  # lost ACK
        try:
            stage(0, limited)
            raise AssertionError("progress credential accessed upload checkpoint")
        except urllib.error.HTTPError as exc:
            assert exc.code == 401
        assert not any(d["id"] == file_id for d in documents(db))
        assert stage(0, token) == {"next": chunk, "resume": {
            "offset": 2 * chunk, "sha256": hashlib.sha256(raw[:2 * chunk]).hexdigest()}}
        result = collection("files")
        assert result["uploaded"] == 1 and result["resumed_bytes"] == chunk
        assert len([d for d in documents(db) if d["title"].startswith("chat")]) == 1
        out = root / "downloaded.bin"
        run(ENGINE, db, "export",file_id,out)
        assert out.read_bytes()==large.read_bytes()
        print("PASS: authenticated interrupted collection upload resumes after digest check")
        empty = root / "empty"
        empty.touch()
        empty_id = str(uuid4())
        run(ENGINE,db,"import",str(uuid4()),empty_id,book,"empty",empty)
        assert collection("files")["downloaded"] == 1
        assert collection("files")["uploaded"] == 0
        assert collection("chats")["downloaded"] == 1
        again=collection("chats")
        assert again["uploaded"] == again["downloaded"] == 0
        assert not any(d["title"]=="private" for d in documents(db))
        for path in [db,peer]:
            chats=[d for d in documents(path) if d["title"].startswith("chat")]
            assert len(chats)==2
            assert {json.loads(run(ENGINE,path,"query",data=dict(op="get",id=d["id"])))["content"]["response"]
                    for d in chats}=={"one","two"}
        print("PASS: selected collections, multi-chunk and empty files, divergent chats, repeat sync")
        # Synchronize the selected note without implicitly sending its PDF.
        paper = root / "paper.pdf"
        make_pdf(paper)
        second_page = extract_pages(paper)[1]
        pdf_id = str(uuid4())
        run(ENGINE, peer, "import", str(uuid4()), pdf_id, book, paper.name, paper)

        def query(path, op, **kwargs):
            return json.loads(run(ENGINE,path,"query",data=dict(op=op,**kwargs)))

        def cite(path):
            key = str(uuid4())
            change = dict(op="cite", id=note,rev=query(path,"get",id=note)["rev"],
                          source=pdf_id,selection=second_page)
            run(ENGINE,path,"run",data=dict(request=key,command=dict(op="apply",change=change)))
            return key

        def sync_links(expect_failure=False):
            args = [ENGINE,peer,"sync-links",note,"http://127.0.0.1:8790"]
            if expect_failure:
                failure = subprocess.run(args,env=env,capture_output=True,timeout=10)
                assert failure.returncode and b"409" in failure.stderr, failure
                return
            return json.loads(run(*args))

        first = cite(peer)
        sync()
        assert not any(d["id"]==pdf_id for d in documents(db))
        sync_links(expect_failure=True)
        assert query(db,"links",id=note)==[]
        collection("files")
        assert sync_links()["uploaded"]==1
        assert query(db,"resolve",link=first)==second_page
        assert query(db,"links",id=pdf_id)[0]["note"]==note
        second = cite(db)
        sync()
        assert sync_links()["downloaded"]==1
        assert query(peer,"resolve",link=second)==second_page
        assert sync_links()["uploaded"]==0

        # Same UUID, same visible text and page positions, different original bytes.
        changed = str(uuid4())
        make_pdf(paper,"version A")
        run(ENGINE,peer,"import",str(uuid4()),changed,book,paper.name,paper)
        make_pdf(paper,"version B")
        run(ENGINE,db,"import",str(uuid4()),changed,book,paper.name,paper)
        pdf_id=changed
        new_link=cite(peer)
        sync()
        sync_links(expect_failure=True)
        assert not any(r["link"]==new_link for r in query(db,"links",id=note))
        print("PASS: two-way exact PDF locations, missing and mismatched originals rejected")
        last = query(db, "timeline")[-1]["seq"]
        with events(token, last) as stream:
            run(PROGRESS, registry, "revoke", "desktop")
            assert stream.readline() == b""
        assert status(token) == 401
        print("PASS: live server denied progress-only and revoked devices")

        def password(value):
            subprocess.run([PROGRESS,registry,"account","owner"],env=env,check=True,
                           input=value.encode(),timeout=30)

        def login(value):
            request = urllib.request.Request("http://127.0.0.1:8790/v1/session",
                data=json.dumps(dict(account="owner",device="tablet",password=value)).encode(),
                headers={"Content-Type":"application/json"})
            with client.open(request,timeout=20) as response:
                assert response.headers["Cache-Control"] == "no-store"
                return response.read().decode()

        password("local-test-password")
        try:
            login("invalid-password")
            raise AssertionError("wrong password accepted")
        except urllib.error.HTTPError as exc:
            assert exc.code == 401
        owner = login("local-test-password")
        assert status(owner)==200
        password("rotated-test-password")
        assert status(owner)==401
        assert status(login("rotated-test-password"))==200
        print("PASS: optional account login and invalidation on password rotation")
    finally:
        server.terminate()
        server.wait(timeout=5)
