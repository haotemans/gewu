"""Linux CI: close a stand-in UI during silent chat, image, model checks and Agent requests."""
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from queue import Queue
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from threading import Event, Thread

from test_workbench_layout import CLIENT, HOST, READY, credentials, expect, fresh, profile, request


class SilentModel(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        self.do_GET()

    def do_GET(self):
        self.server.received.put(self.path)
        self.server.release.wait(20)


def verify(binary, root, server):
    env = profile(root / "user")
    host = root / "gewu-workbench"
    shutil.copy2(binary, host)
    stub = root / "GEWU.exe"
    stub.write_text('#!/bin/sh\nwhile [ ! -f "$LOCALAPPDATA/closed" ]; do sleep 0.03; done\n')
    stub.chmod(0o700)
    closed = Path(env["LOCALAPPDATA"]) / "closed"
    db = root / "example.sqlite"
    base = f"http://{HOST}:{server.server_port}/v1"
    with subprocess.Popen([host, db, "--desktop"], cwd=root, env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, text=True) as child, ThreadPoolExecutor(5) as pool:
        try:
            ready = pool.submit(child.stdout.readline)
            assert ready.result(15).strip() == READY
            h = credentials(expect("status", {}, CLIENT)["session"])
            book, note = fresh(), fresh()
            for key in [book, note]:
                content = dict(kind="book") if key == book else dict(kind="note", text="阅读材料")
                change = dict(op="create", id=key, book=book, title="课程", content=content)
                expect("run", dict(request=fresh(), command=dict(op="apply", change=change)), h)
            for vendor in ["openai", "images"]:
                expect("ai-config", dict(op="save", provider=vendor, model="test", base_url=base), h)
            source = dict(id=note, rev=1, part=0, quote="阅读材料")
            query = dict(book=book, prompt="解释", context=dict(sources=[source]))
            agent = expect("agent-preview", query, h)
            expect("agent-start", dict(request=agent["request"], allow_cloud=True), h)
            assert server.received.get(timeout=5) == "/v1/chat/completions"
            chat = expect("preview", query, h)
            pool.submit(request, "ask", dict(request=chat["request"], allow_cloud=True), h)
            assert server.received.get(timeout=5) == "/v1/chat/completions"
            image = expect("illustration", dict(op="preview", prompt="原理图"), h)
            pool.submit(request, "illustration", dict(op="generate", request=image["request"], allow_cloud=True), h)
            assert server.received.get(timeout=5) == "/v1/images/generations"
            for op, route in [("models", "/v1/models"), ("test", "/v1/chat/completions")]:
                pool.submit(request, "ai-config", dict(op=op, provider="openai", model="test", base_url=base), h)
                assert server.received.get(timeout=5) == route
            # Slow network checks must not hold the settings lock or delay shutdown.
            assert expect("ai-config", dict(op="get"), h)["model"] == "test"
            pool.submit(request, "changes", dict(after="999999999"), h)
            closed.touch()
            assert child.wait(timeout=4) == 0
            with sqlite3.connect(db.as_uri() + "?mode=ro", uri=True) as check:
                rows = dict(check.execute("SELECT id, state FROM jobs"))
                assert rows == {chat["request"]: "cancelled", agent["request"]: "cancelled"}, rows
                assert check.execute("PRAGMA quick_check").fetchone() == ("ok",)
        finally:
            closed.touch(exist_ok=True)
            server.release.set()
            if child.poll() is None:
                child.terminate()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer((HOST, 0), SilentModel) as mock:
        mock.received = Queue()
        mock.release = Event()
        thread = Thread(target=mock.serve_forever, daemon=True)
        thread.start()
        try:
            verify(Path(sys.argv[1]).resolve(), Path(tmp), mock)
        finally:
            mock.shutdown()
            thread.join(timeout=5)
    print("PASS: closing desktop stops a silent chat, background Agent, image, model checks and change poll")
