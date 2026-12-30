"""Probe the downloaded host against synthetic providers. No remote keys or requests."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
import tempfile
from threading import Thread
from urllib.parse import parse_qs, urlsplit

from test_model_interfaces import PNG
from test_workbench_layout import CLIENT, HOST, credentials, expect, profile, workbench

DRAFT = "temporary-fixture"
STORED = "saved-fixture"


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, value, code=200):
        data = value if isinstance(value, bytes) else json.dumps(value).encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/event-stream" if isinstance(value, bytes) else "application/json")
        if code == 302:
            self.send_header("Location", "/untrusted/models")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.server.calls.append((self.path, self.headers, None))
        parts = urlsplit(self.path)
        if parts.path.startswith("/status/"):
            return self.reply(dict(error=DRAFT), int(parts.path.split("/")[2]))
        if parts.path.startswith("/loop/"):
            return self.reply(dict(data=[dict(id="one")], has_more=True, last_id="one"))
        if parts.path.startswith("/empty/"):
            return self.reply(dict(data=[]))
        if parts.path.startswith("/large/"):
            return self.reply(dict(data=[dict(id=str(i)) for i in range(4200)]))
        if parts.path.startswith("/gemini/"):
            if parts.query:
                return self.reply(dict(models=[dict(name="models/next")]))
            return self.reply(dict(models=[
                dict(name="models/fixture", supportedGenerationMethods=["generateContent"]),
                dict(name="models/embed", supportedGenerationMethods=["embedContent"]),
                dict(name="models/../bad"), dict(name="models/fixture"),
            ], nextPageToken="next /+&"))
        if parts.query:
            return self.reply(dict(data=[dict(id="fixture"), dict(id="next")]))
        self.reply(dict(data=[dict(id="fixture", key=DRAFT), dict(id=DRAFT), dict(id="echo-" + DRAFT),
                              dict(id=""), dict(id="x\nbad"), dict(id="m" * 257), dict(id="fixture")],
                        has_more=True, last_id="next /+&", next="https://example.invalid"))

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.calls.append((self.path, self.headers, body))
        if self.path.startswith("/status/"):
            return self.reply(dict(error=DRAFT), int(self.path.split("/")[2]))
        if self.path.endswith("/responses"):
            return self.reply(dict(status="completed", output=[
                dict(type="message", role="assistant", content=[dict(type="output_text", text=DRAFT)])]))
        if self.path.endswith("/messages"):
            return self.reply(dict(stop_reason="end_turn", content=[dict(type="text", text="OK")]))
        if self.path.endswith(":generateContent"):
            return self.reply(dict(candidates=[dict(finishReason="STOP", content=dict(parts=[dict(text="OK")]))]))
        if self.path.endswith("/images/generations"):
            return self.reply(dict(data=[dict(b64_json=PNG if body["model"] == "fixture" else "AAAA")]))
        if body["model"] == "empty":
            return self.reply(b'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
        if body["model"] == "partial":
            return self.reply(b'data: {"choices":[{"delta":{"content":"OK"}}]}\n\n')
        return self.reply(b'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')


def check_headers(headers, protocol):
    assert DRAFT not in headers.get("User-Agent", "")
    if protocol == "gemini":
        assert headers["x-goog-api-key"] == DRAFT and "Authorization" not in headers
    elif protocol == "anthropic":
        assert headers["x-api-key"] == DRAFT and headers["anthropic-version"] == "2023-06-01"
        assert "Authorization" not in headers
    else:
        assert headers["Authorization"] == "Bearer " + DRAFT


def verify(binary, root, server):
    env = profile(root / "profile")
    url = f"http://{HOST}:{server.server_port}"
    with workbench(binary, root / "scratch.sqlite", env) as session:
        h = credentials(session)
        initial = expect("ai-config", dict(op="get"), h)
        initial_image = expect("ai-config", dict(op="image-get"), h)
        draft = dict(provider="openai", model="fixture", base_url=url + "/v1", api_key=DRAFT)

        def probe(op, **options):
            result = expect("ai-config", dict(draft, op=op, **options), h)
            assert DRAFT not in str(result) and STORED not in str(result)
            return result

        expect("ai-config", dict(draft, op="models"), CLIENT, 412)
        expect("ai-config", dict(draft, op="test", prompt="private"), h, 400)
        expect("ai-config", dict(draft, op="test-image", provider="images"), h, 400)
        assert probe("test", provider="images")["error"] == "invalid_config"
        assert probe("models", clear_key=True)["error"] == "invalid_config"
        assert probe("test", model="")["error"] == "invalid_model"
        assert probe("models", api_key="bad key")["error"] == "invalid_key"
        assert probe("models", base_url="http://remote.invalid/v1")["error"] == "invalid_config"
        assert probe("models", base_url=url + "/v1?bad=1")["error"] == "invalid_config"
        assert probe("test", provider="claude", protocol="anthropic")["error"] == "invalid_config"
        assert not server.calls

        for protocol, suffix in [("chat", "chat/completions"), ("responses", "responses"),
                                 ("anthropic", "messages"), ("gemini", "models/fixture:generateContent"),
                                 ("images", "images/generations")]:
            path = "/" + protocol + "/v1"
            image = protocol == "images"
            fields = dict(base_url=url + path + "/" + suffix, provider="images" if image else "openai",
                          protocol=protocol)
            result = probe("models", model="", **fields)
            assert result["models"] == ["fixture", "next"] and not result["truncated"]
            assert len(server.calls) == 2
            cursor = dict(gemini="pageToken", anthropic="after_id").get(protocol, "after")
            for query in [{}, {cursor: ["next /+&"]}]:
                address, headers, body = server.calls.pop(0)
                assert urlsplit(address).path == path + "/models" and parse_qs(urlsplit(address).query) == query
                assert body is None
                check_headers(headers, protocol)
            if image:
                result = probe("test-image", allow_cloud=True, **fields)
            else:
                result = probe("test", **fields)
            assert result["ok"] and result["elapsed_ms"] >= 0 and set(result) == {"ok", "elapsed_ms"}
            address, headers, sent = server.calls.pop()
            assert address == path + "/" + suffix and not server.calls
            check_headers(headers, protocol)
            assert DRAFT not in str(sent)
            if image:
                assert sent == dict(prompt="白底蓝色圆形，无文字。", model="fixture", n=1, size="1024x1024")
            else:
                assert "Reply only with OK." in str(sent) and "512" in str(sent)
                if protocol == "chat":
                    assert sent["stream"] and len(sent["messages"]) == 1
                if protocol == "responses":
                    assert sent["store"] is False

        for code, error in [(401, "authentication"), (403, "authentication"), (402, "billing"),
                            (429, "rate_limited"), (404, "rejected"), (500, "upstream"), (302, "upstream")]:
            for op in ("models", "test"):
                assert probe(op, base_url=url + "/status/" + str(code))["error"] == error
                assert len(server.calls) == 1  # no retries or redirects
                server.calls.clear()
        for model in ("empty", "partial"):
            assert probe("test", model=model)["error"] == "upstream"
        assert probe("test-image", provider="images", model="bad", allow_cloud=True)["error"] == "invalid_image"
        assert probe("models", base_url=url + "/empty")["models"] == []
        assert len(probe("models", base_url=url + "/large")["models"]) == 4096
        server.calls.clear()
        repeated = probe("models", base_url=url + "/loop")
        assert repeated["truncated"] and repeated["models"] == ["one"] and len(server.calls) == 2
        server.calls.clear()
        assert expect("ai-config", dict(op="get"), h) == initial
        assert expect("ai-config", dict(op="image-get"), h) == initial_image
        assert not list((root / "profile").rglob("ai-*.json"))
        assert probe("test", api_key="")["ok"] and server.calls.pop()[1]["Authorization"] == "Bearer local"

        # Windows credentials are user-scoped even with a temporary LOCALAPPDATA.
        # Only seed saved credentials in the isolated Unix test profile.
        if os.name != "nt":
            expect("ai-config", dict(draft, op="save", api_key=STORED), h)
            assert probe("test", api_key="")["ok"] and server.calls.pop()[1]["Authorization"] == "Bearer " + STORED
            assert probe("test")["ok"] and server.calls.pop()[1]["Authorization"] == "Bearer " + DRAFT
            assert probe("test", base_url=url + "/elsewhere", api_key="")["ok"]
            assert server.calls.pop()[1]["Authorization"] == "Bearer local"
            assert probe("models", base_url="https://other.invalid/v1", api_key="")["error"] == "gateway_changed"
            assert probe("test", api_key="")["ok"] and server.calls.pop()[1]["Authorization"] == "Bearer " + STORED


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer((HOST, 0), Provider) as mock:
        mock.calls = []
        thread = Thread(target=mock.serve_forever, daemon=True)
        thread.start()
        try:
            verify(Path(sys.argv[1]).resolve(), Path(tmp), mock)
        finally:
            mock.shutdown()
            thread.join(timeout=5)
    print("PASS: read-only model discovery, five protocol probes, pagination, errors and credential scope")
