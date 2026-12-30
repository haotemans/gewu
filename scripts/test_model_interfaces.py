"""Exercise the five model protocols through a disposable host, without any remote service."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
from threading import Thread

from test_workbench_layout import CLIENT, HOST, credentials, expect, fresh, profile, workbench


PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
RESPONSES = {
    "responses": dict(status="completed", output=[
        dict(type="reasoning", text="hidden"),
        dict(type="message", role="assistant", content=[dict(type="output_text", text="讲解")])]),
    "messages": dict(stop_reason="end_turn", content=[
        dict(type="thinking", thinking="hidden"), dict(type="text", text="讲解")]),
    "fixture:generateContent": dict(candidates=[dict(finishReason="STOP", content=dict(parts=[
        dict(thought=True, text="hidden"), dict(text="讲解")]))]),
    "generations": dict(data=[dict(b64_json=PNG)]),
}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers["content-length"]))
        self.server.calls.append((self.path, self.headers, len(body), json.loads(body)))
        suffix = self.path.rsplit("/", 1)[1]
        if suffix == "completions":
            chunk = dict(choices=[dict(delta=dict(content="讲解"), finish_reason="stop")])
            data = ("data: " + json.dumps(chunk) + "\n\ndata: [DONE]\n\n").encode()
        else:
            data = json.dumps(RESPONSES[suffix]).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream" if suffix == "completions" else "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def verify(binary, root, server):
    env = profile(root / "profile")
    base = f"http://{HOST}:{server.server_port}/v1"
    book, source = fresh(), fresh()
    with workbench(binary, root / "test.sqlite", env) as session:
        h = credentials(session)
        for key in [book, source]:
            content = dict(kind="book") if key == book else dict(kind="note", text="光的折射")
            change = dict(op="create", id=key, book=book, title="课本", content=content)
            expect("run", dict(request=fresh(), command=dict(op="apply", change=change)), h)

        for vendor, mode in [
            ("deepseek", "chat"), ("openai", "responses"), ("claude", "anthropic"),
            ("gemini", "gemini"), ("grok", "chat"), ("qwen", "chat"), ("kimi", "chat"), ("glm", "chat"),
        ]:
            cfg = expect("ai-config", dict(op="save", provider=vendor, model="fixture", protocol=mode), h)
            assert cfg["protocol"] == mode and cfg["endpoint"].startswith("https://")
            assert "api_key" not in str(cfg)
        expect("ai-config", dict(op="save", provider="gemini", protocol="gemini", model="../bad"), h, 409)
        expect("ai-config", dict(op="save", provider="claude", model="fixture", base_url=base), h, 409)
        assert not server.calls
        for mode, suffix in [("chat", "chat/completions"), ("responses", "responses"),
                             ("anthropic", "messages"), ("gemini", "models/fixture:generateContent")]:
            cfg = expect("ai-config", dict(op="save", provider="openai", protocol=mode,
                                           model="fixture", base_url=base), h)
            assert cfg["endpoint"] == base + "/" + suffix
            req = dict(book=book, prompt="解释", context=dict(sources=[dict(id=source, rev=1)]))
            shown = expect("preview", req, h)
            assert shown["endpoint"] == cfg["endpoint"] and not server.calls
            result = expect("ask", dict(request=shown["request"], allow_cloud=True), h)
            saved = expect("query", dict(op="get", id=result["id"]), h)
            assert saved["content"]["response"] == "讲解"
            path, headers, size, sent = server.calls.pop()
            assert path == "/v1/" + suffix and shown["request_bytes"] == size and "光的折射" in str(sent)
            if mode == "anthropic":
                assert headers.get("x-api-key") == "local" and headers["anthropic-version"] == "2023-06-01"
                assert "Authorization" not in headers and sent["system"] and sent["messages"][0]["role"] == "user"
            elif mode == "gemini":
                assert headers.get("x-goog-api-key") == "local" and "Authorization" not in headers
                assert sent["systemInstruction"]["parts"] and sent["contents"][0]["role"] == "user"
            else:
                assert headers["Authorization"] == "Bearer local"
                if mode == "responses":
                    assert sent["store"] is False and sent["input"][0]["role"] == "user" and sent["instructions"]
                else:
                    assert sent["stream"] and sent["messages"][0]["role"] == "system"

        config = dict(op="save", provider="images", model="diagram", protocol="images", base_url=base)
        expect("ai-config", config, h)
        assert expect("ai-config", dict(op="get"), h)["model"] == "fixture"
        assert expect("ai-config", dict(op="image-get"), h)["model"] == "diagram"
        req = dict(op="preview", prompt="画出光线从空气进入水的折射过程")
        expect("illustration", req, CLIENT, 412)
        expect("illustration", dict(req, prompt="x" * 4001), h, 409)
        shown = expect("illustration", req, h)
        confirm = dict(op="generate", request=shown["request"], allow_cloud=True)
        expect("illustration", dict(confirm, prompt="changed"), h, 409)
        expect("illustration", dict(confirm, allow_cloud=False), h, 409)
        assert not server.calls
        image = expect("illustration", confirm, h)
        assert image["image"] == "data:image/png;base64," + PNG
        expect("illustration", confirm, h, 409)
        path, headers, size, sent = server.calls.pop()
        assert path == "/v1/images/generations" and headers["Authorization"] == "Bearer local"
        assert size == shown["request_bytes"] and sent == shown["payload"]
        assert sent == dict(model="diagram", prompt=req["prompt"], n=1, size="1024x1024")
        shown = expect("illustration", req, h)
        expect("ai-config", dict(config, model="changed"), h)
        expect("illustration", dict(confirm, request=shown["request"]), h, 409)
        assert not server.calls


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer((HOST, 0), Handler) as mock:
        mock.calls = []
        thread = Thread(target=mock.serve_forever, daemon=True)
        thread.start()
        try:
            verify(Path(sys.argv[1]).resolve(), Path(tmp), mock)
        finally:
            mock.shutdown()
            thread.join(timeout=5)
    print("PASS: eight profiles, five request formats, private content, one-use diagram approval")
