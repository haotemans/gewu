#!/usr/bin/env python3
"""Verify scoped four-stage reviews and cancellation on a disposable loopback host."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
from threading import Event, Thread
import time

from test_reading_guide import upload
from test_workbench_layout import CLIENT, HOST, credentials, expect, fresh, profile, request, workbench


@contextmanager
def model_server():
    calls = []
    gate = Event()
    gate.set()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            wire = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            role = wire["messages"][0]["content"].partition(":")[0].lower()
            payload = json.loads(wire["messages"][1]["content"])
            calls.append((role, payload))
            if "response_format" in wire:
                self.server.formats.append((role, wire["response_format"]))
                if getattr(self.server, "reject_format", False):
                    self.send_error(400, "Unsupported response format")
                    return
            if role == "planner":
                gate.wait(8)
                content = "```json\n" + json.dumps(dict(steps=["compare"], tools=[dict(name="find", text="flag")])) + "\n```"
            elif role == "reviewer":
                review = getattr(self.server, "review", None)
                content = review(payload["request"]) if review else "flag 保存运行状态，可以用 bit。"
            else:
                content = "private " + role + " draft"
            frame = dict(choices=[dict(delta=dict(content=content), finish_reason="stop")])
            data = ("data: " + json.dumps(frame) + "\n\ndata: [DONE]\n\n").encode()
            try:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except OSError:  # The host may drop the stream on cancellation.
                pass

    with ThreadingHTTPServer((HOST, 0), Handler) as server:
        server.formats = []
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server, calls, gate
        finally:
            gate.set()
            server.shutdown()
            thread.join(timeout=5)


def verify(binary, root):
    db = root / "review.sqlite"
    env = profile(root / "profile")
    book, other = fresh(), fresh()
    with model_server() as (server, calls, gate), workbench(binary, db, env) as session:
        h = credentials(session)
        base = f"http://{HOST}:{server.server_port}/v1"
        expect("ai-config", dict(op="save", provider="openai", model="fixture", base_url=base), h)

        def apply(**change):
            return expect("run", dict(request=fresh(), command=dict(op="apply", change=change)), h)

        for bid in [book, other]:
            apply(op="create", book=bid, id=bid, title="笔记本", content=dict(kind="book"))
        primary = upload(book, "first.txt", "private-one\nflag 保存运行状态。", h)
        extra = upload(book, "second.txt", "bit 占一位。\nprivate-two", h)
        sources = [dict(id=primary, part=0, rev=1, quote="flag 保存运行状态。"),
                   dict(id=extra, part=0, rev=1, quote="bit 占一位。")]
        req = dict(book=book, context=dict(sources=sources), prompt="分析用法")
        for op in ["preview", "start", "list", "status", "cancel"]:
            expect("agent-" + op, {}, CLIENT, 412)
        for patch in [{"global": True}, dict(memories=["a"]), dict(parent=fresh()),
                      dict(sources=[dict(sources[0], quote=None)]), dict(sources=sources * 9)]:
            expect("agent-preview", dict(req, context={**req["context"], **patch}), h, 409)
        expect("agent-preview", dict(req, book=other), h, 409)
        expect("agent-preview", dict(req, topic="practice"), h, 409)
        expect("agent-preview", dict(req, guide=True), h, 409)

        # Check an actual Gemini preview without a key or an outbound request.
        config = expect("ai-config", dict(op="save", provider="gemini", model="fixture-gemini"), h)
        shown = expect("agent-preview", req, h)
        assert shown["provider"] == "gemini" and config["endpoint"] == shown["endpoint"]
        assert shown["ready"] == config["has_key"]
        assert shown["endpoint"] == "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
        assert not calls and "api_key" not in str(shown)
        expect("ai-config", dict(op="save", provider="openai", model="fixture", base_url=base), h)
        expect("agent-start", dict(request=shown["request"], allow_cloud=True), h, 409)

        def prepare():
            shown = expect("agent-preview", req, h)
            assert shown["ready"] and shown["max_calls"] == 4 and shown["max_tools"] == 4
            assert [row["text"] for row in shown["payload"]["evidence"]["sources"]] == [s["quote"] for s in sources]
            assert shown["endpoint"] == base + "/chat/completions"
            return shown, dict(request=shown["request"], allow_cloud=True)

        def wait_for(ref, state, count):
            end = time.monotonic() + 10
            while time.monotonic() < end:
                info = expect("agent-status", ref, h)
                if info["state"] == state and len(calls) == count:
                    return info
                time.sleep(.04)
            raise AssertionError((info, calls))

        # One-shot file chat needs no dummy note and cannot be upgraded
        # to a four-step review. Practice remains note-only.
        expect("preview", dict(req, topic="quiz"), h, 409)
        ask = expect("preview", req, h)
        confirm = dict(request=ask["request"], allow_cloud=True)
        expect("agent-start", confirm, h, 409)
        assert not calls
        assert expect("ask", confirm, h)["id"] == ask["request"]
        assert len(calls) == 1 and calls[0][1] == ask["payload"]
        assert not any(secret in str(calls) for secret in ["private-one", "private-two"])
        calls.clear()
        shown, confirm = prepare()
        ref = dict(book=book, request=shown["request"])
        expect("ask", confirm, h, 409)
        expect("agent-start", dict(confirm, prompt="swap"), h, 409)
        assert not calls and not expect("agent-list", dict(book=book), h)
        assert expect("agent-start", confirm, h)["id"] == ref["request"]
        expect("agent-start", confirm, h, 409)
        done = wait_for(ref, "done", 4)
        assert len(done["steps"]) == 4 and all(row["state"] == "done" for row in done["steps"])
        assert not any(text in str(done) for text in ["draft", "private", "output", "quote", "endpoint"])
        assert [r for r, _ in calls][::3] == ["planner", "reviewer"]
        assert {r for r, _ in calls[1:3]} == {"researcher", "tutor"}
        assert "private-one" not in str(calls) and "private-two" not in str(calls)
        assert shown["payload"] == calls[0][1]
        for _, data in calls[1:]:
            assert shown["payload"] == data["request"]
            assert data["work"]["outputs"][0]["matches"] == [dict(id=primary, part=0)]
        assert calls[-1][1]["lesson"] == "private tutor draft"
        assert calls[-1][1]["research"] == "private researcher draft"
        assert expect("query", dict(op="get", id=ref["request"]), h)["content"]["response"].startswith("flag")
        assert len(expect("agent-list", dict(book=book), h)) == 1
        assert not expect("agent-list", dict(book=other), h)
        expect("agent-status", dict(ref, book=other), h, 409)
        expect("agent-cancel", ref, h, 409)
        gate.clear()
        _, interrupted = prepare()
        ref["request"] = interrupted["request"]
        expect("agent-start", interrupted, h)
        assert wait_for(ref, "running", 5)["steps"][0]["step"] == "planner"
        # A second independent job can run. A saturated host must neither
        # launch an orphan nor reserve another provider call.
        _, peer = prepare()
        peer_ref = dict(book=book, request=peer["request"])
        expect("agent-start", peer, h)
        wait_for(peer_ref, "running", 6)
        _, excess = prepare()
        expect("agent-start", excess, h, 429)
        assert len(calls) == 6 and len(expect("agent-list", dict(book=book), h)) == 3
        assert expect("agent-cancel", peer_ref, h)["state"] == "cancelled"
        expect("agent-cancel", dict(ref, book=other), h, 409)
        assert expect("agent-cancel", ref, h)["state"] == "cancelled"
        gate.set()
        expect("query", dict(op="get", id=ref["request"]), h, 409)
        _, stale = prepare()
        # The 429 response did not consume this unused confirmation.
        ref["request"] = excess["request"]
        gate.clear()
        end = time.monotonic() + 5
        while True:
            status, queued = request("agent-start", excess, h)
            if status == 200:
                assert json.loads(queued)["id"] == ref["request"]
                break
            assert status == 429 and time.monotonic() < end, status
            time.sleep(.04)
        wait_for(ref, "running", 7)
        apply(op="archive", id=extra, rev=1, archived=True)
        gate.set()
        wait_for(ref, "failed", 7)
        expect("agent-start", stale, h, 409)
        assert len(calls) == 7
        expect("query", dict(op="get", id=ref["request"]), h, 409)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        verify(Path(sys.argv[1]).resolve(), Path(tmp))
    print("PASS: bounded file-based Agent, four calls, live journal, scope, cancellation and stale sources")
