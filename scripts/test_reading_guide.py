#!/usr/bin/env python3
"""Exercise a real workbench with a disposable OpenAI-compatible loopback endpoint."""

from contextlib import contextmanager
import http.client
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import sys
import tempfile
from threading import Thread

from test_workbench_layout import CLIENT, HOST, PORT, credentials, expect, fresh, profile, workbench


@contextmanager
def model_server():
    calls = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            calls.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            content = json.dumps(self.server.output, ensure_ascii=False)
            frame = dict(choices=[dict(delta=dict(content=content), finish_reason="stop")])
            data = ("data: " + json.dumps(frame) + "\n\ndata: [DONE]\n\n").encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    with HTTPServer((HOST, 0), Handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server, calls
        finally:
            server.shutdown()
            thread.join(timeout=5)


def upload(book, name, text, h):
    conn = http.client.HTTPConnection(HOST, PORT, timeout=5)
    try:
        conn.request("POST", f"/ui/import/{book}/{name}", text.encode(),
                     {**h, "Content-Type": "application/octet-stream"})
        result = json.loads(conn.getresponse().read())
        assert result["indexed"]
        return result["id"]
    finally:
        conn.close()


def verify(binary, root):
    db = root / "notes.sqlite"
    env = profile(root / "profile")
    book = fresh()
    quote = "bit 定义普通状态变量。sbit 绑定位地址。"
    with model_server() as (server, calls), workbench(binary, db, env) as session:
        h = credentials(session)
        base_url = f"http://{HOST}:{server.server_port}/v1"
        config = expect("ai-config", dict(op="save", provider="openai", model="fixture", base_url=base_url), h)
        assert config["endpoint"] == base_url + "/chat/completions"

        def run(**command):
            return expect("run", dict(request=fresh(), command=command), h)

        run(op="apply", change=dict(op="create", book=book, id=book, title="实验", content=dict(kind="book")))
        file = upload(book, "notes.txt", "do not send\n" + quote + "\nprivate notes", h)
        source = dict(id=file, rev=1, part=0, quote=quote)
        create = dict(request=fresh(), command=dict(op="create_guide", book=book, source=source))
        expect("run", create, CLIENT, 412)
        local = expect("run", create, h)
        view = dict(op="reading_guide", book=book, id=local["id"])
        expect("query", view, CLIENT, 412)
        assert expect("query", view, h)["local"]
        req = dict(book=book, prompt="讲解变量", context=dict(sources=[source]), guide=True)
        for patch in (dict(sources=[source, source]), {"global": True}, dict(memories=["test"]),
                      dict(parent=fresh()), dict(sources=[dict(source, part=1)]),
                      dict(sources=[dict(source, quote=None)]), dict(sources=[dict(source, quote="别的段落")])):
            expect("preview", dict(req, context={**req["context"], **patch}), h, 409)
        expect("preview", dict(req, topic="同时出题"), h, 409)
        expect("preview", dict(req, book=fresh()), h, 409)
        expect("preview", req, CLIENT, 412)
        shown = expect("preview", req, h)
        assert shown["payload"] == dict(instruction=req["prompt"], source=dict(
            id=file, title="notes.txt", rev=1, part=0, text=quote))
        assert not calls
        confirm = dict(request=shown["request"], allow_cloud=True)
        expect("ask", dict(confirm, prompt="换一个问题"), h, 409)
        assert not calls
        server.output = dict(
            layout="checklist", title="位变量", summary="两种声明的用途不同。",
            points=[dict(label="bit", detail="保存状态", quote="bit 定义普通状态变量。"),
                    dict(label="sbit", detail="指定位地址", quote="sbit 绑定位地址。")],
            quiz=dict(prompt="flag 作为普通状态变量应使用什么？", choices=["bit", "sbit", "void"],
                      answer=0, explanation="bit 可保存逻辑状态。"))
        saved = expect("ask", confirm, h)
        assert saved["id"] == saved["draft"] == shown["request"]
        expect("ask", confirm, h, 409)
        assert len(calls) == 1 and calls[0][0] == "/v1/chat/completions"
        wire = calls[0][1]
        assert wire["model"] == "fixture" and wire["stream"]
        assert len(wire["messages"]) == 2 and json.loads(wire["messages"][1]["content"]) == shown["payload"]
        assert "private notes" not in str(wire) and "do not send" not in str(wire)
        view["id"] = saved["id"]
        pending = expect("query", view, h)
        assert pending["state"] == "pending" and "quiz" not in pending
        assert pending["layout"] == "checklist"
        run(op="review_activity", draft=saved["id"], approve=True)
        ready = expect("query", view, h)
        assert ready["state"] == "ready" and "answers" not in ready["quiz"]["exercise"]
        assert ready["quiz"]["single_choice"] is True and "explanation" not in ready["quiz"]
        assert not run(op="submit", activity=saved["id"], reply=[1])["correct"]
        assert run(op="submit", activity=saved["id"], reply=[0])["correct"]
        # Personal notes require a second, local-only preview. Keep existing
        # Markdown untouched, including concurrent edits and repeated saves.
        count = len(calls)
        request = fresh()
        plan = dict(book=book, title="我的笔记", memo="**我的推导**", include_quote=True, source=source,
                    guide=saved["id"], points=[1], tasks=True)

        def preview(who, body):
            return dict(op="reading_note_preview", request=who, plan=body)

        def commit(who, body, proof):
            return dict(request=who, command=dict(op="save_reading_note", plan=body,
                                                 approval_digest=proof["approval_digest"]))

        expect("query", preview(request, plan), CLIENT, 412)
        for patch in [dict(points=[2]), dict(points=[1, 1]), dict(guide=fresh()), dict(checked=[0]),
                      dict(checked=[1, 1]), dict(tasks=False, checked=[1]),
                      dict(source=dict(source, quote="bit")), dict(book=fresh())]:
            expect("query", preview(request, dict(plan, **patch)), h, 409)
        shown_note = expect("query", preview(request, plan), h)
        markdown = shown_note["markdown"]
        assert markdown.count("- [ ]") == 1 and "- [ ] **sbit**" in markdown
        completed = dict(plan, checked=[1])
        assert "- [x] **sbit**" in expect("query", preview(request, completed), h)["markdown"]
        expect("run", commit(request, completed, shown_note), h, 409)
        assert "AI 生成" in markdown and "指定位地址" in markdown and "保存状态" not in markdown
        assert quote in markdown and "private notes" not in markdown and "普通状态变量应使用" not in markdown
        expect("query", dict(op="get", id=request), h, 409)
        expect("run", commit(request, dict(plan, memo="replaced"), shown_note), h, 409)
        expect("run", commit(request, plan, shown_note), CLIENT, 412)
        receipt = expect("run", commit(request, plan, shown_note), h)
        assert receipt["id"] == request and expect("run", commit(request, plan, shown_note), h) == receipt
        assert expect("query", dict(op="get", id=request), h)["content"]["text"] == markdown
        reference = dict(op="reading_note_source", book=book, note=request, request=request)
        expect("query", reference, CLIENT, 412)
        assert expect("query", reference, h) == source
        links = dict(op="reading_note_links", book=book, note=request, rev=1)
        entry = dict(request=request, id=file, rev=1, part=0)
        expect("query", links, CLIENT, 412)
        expect("query", dict(links, book=fresh()), h, 409)
        assert expect("query", links, h) == [entry]
        expect("query", dict(reference, note=fresh()), h, 409)
        append = fresh()
        addition = dict(plan, title="", target=dict(id=request, rev=1), memo="第二次笔记", points=[],
                        guide=None, include_quote=False, tasks=False)
        previous = expect("query", preview(append, addition), h)
        run(op="apply", change=dict(op="edit", id=request, rev=1, text=markdown + "\n并发修改"))
        expect("run", commit(append, addition, previous), h, 409)
        addition["target"]["rev"] = 2
        proof = expect("query", preview(append, addition), h)
        assert expect("run", commit(append, addition, proof), h)["rev"] == 3
        text = expect("query", dict(op="get", id=request), h)["content"]["text"]
        assert text == markdown + "\n并发修改\n\n" + proof["markdown"]
        assert expect("query", dict(reference, request=append), h) == source
        copy = fresh()
        run(op="apply", change=dict(op="create", id=copy, book=book, title="伪造链接",
                                    content=dict(kind="note", text=text)))
        expect("query", dict(reference, note=copy), h, 409)
        assert expect("query", dict(links, note=copy), h) == []
        expect("query", links, h, 409)  # old revision
        second = dict(entry, request=append)
        assert expect("query", dict(links, rev=3), h) == [entry, second]
        reordered = "\n\n".join([proof["markdown"], markdown, proof["markdown"]])
        run(op="apply", change=dict(op="edit", id=request, rev=3, text=reordered))
        assert expect("query", dict(links, rev=4), h) == [second, entry]
        run(op="apply", change=dict(op="edit", id=request, rev=4, text=markdown))
        assert expect("query", dict(links, rev=5), h) == [entry]
        expect("query", dict(reference, request=append), h, 409)
        assert len(calls) == count
        before_change = fresh()
        stale_note = expect("query", preview(before_change, plan), h)
        valid = server.output
        for invalid in [dict(valid, points=[valid["points"][0], dict(valid["points"][1], quote="凭空杜撰")]),
                        dict(valid, quiz=dict(valid["quiz"], answer=5)),
                        dict(valid, quiz=dict(valid["quiz"], choices=["A", " A", "C"])),
                        dict(valid, layout="script"),
                        dict(valid, action="untrusted"), "plain text"]:
            server.output = invalid
            bad = expect("preview", req, h)["request"]
            expect("ask", dict(request=bad, allow_cloud=True), h, 409)
            expect("query", dict(op="get", id=bad), h, 409)
            assert expect("query", dict(op="drafts", book=book), h) == []
        stale = expect("preview", req, h)["request"]
        before = len(calls)
        run(op="apply", change=dict(op="archive", id=file, rev=1, archived=True))
        expect("ask", dict(request=stale, allow_cloud=True), h, 409)
        expect("query", view, h, 409)
        expect("query", reference, h, 409)
        # A stale link remains a link. The index must not return quoted text.
        assert expect("query", dict(links, rev=5), h) == [entry]
        expect("run", commit(before_change, plan, stale_note), h, 409)
        expect("query", dict(op="get", id=before_change), h, 409)
        assert len(calls) == before


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        verify(Path(sys.argv[1]).resolve(), Path(tmp))
    print("PASS: local and loopback guides, exact excerpt, grading, rejection, notes, tasks and backlinks")
