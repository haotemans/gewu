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
from test_workbench_layout import CLIENT, HOST, credentials, expect, fresh, profile, workbench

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
        if parts.path.startswith("/saved/"):
            return self.reply(dict(data=[dict(id="first"), dict(id="second"), dict(id="first"), dict(id="unselected")]))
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
        echoed = self.headers.get("Authorization", "Bearer " + DRAFT).removeprefix("Bearer ")
        self.reply(dict(data=[dict(id="fixture", key=echoed), dict(id=echoed), dict(id="echo-" + echoed),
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
            pending = probe("models", api_key="")
            server.calls.clear()
            save = dict(draft, op="save", api_key="", catalog_id=pending["catalog_id"], checked_models=["fixture", "next"])
            expect("ai-config", dict(save, api_key=DRAFT), h, 409)
            saved = expect("ai-config", save, h)
            assert STORED not in str(saved) and "catalog_id" not in str(saved)
            assert saved["profiles"][0]["checked_models"] == ["fixture", "next"]
            assert expect("ai-config", dict(draft, op="save", api_key=STORED), h) == saved
            updated = expect("ai-config", dict(draft, op="save", api_key=DRAFT), h)
            assert "checked_models" not in updated["profiles"][0]


def verify_catalog(binary, root, server):
    """Saving and switching are local, scoped to a profile, and survive a restart."""
    env = profile(root / "catalog-profile")
    db = root / "catalog.sqlite"
    url = f"http://{HOST}:{server.server_port}"
    chat = dict(provider="openai", protocol="responses", base_url=url + "/saved/v1", model="first")
    switch = dict(chat, op="switch", model="second")
    image = dict(chat, provider="images", protocol="images")
    other = dict(chat, provider="deepseek", protocol="chat", model="manual")
    with workbench(binary, db, env) as session:
        h = credentials(session)
        # Avoid using any machine-wide Windows credential on a developer's desktop.
        if os.name == "nt" and any(expect("ai-config", dict(op=op), h)["key_source"] == "credential"
                                   for op in ("get", "image-get")):
            raise RuntimeError("Run the catalog fixture on a clean profile without saved model keys")
        found = expect("ai-config", dict(chat, op="models"), h)
        ticket = found["catalog_id"]
        assert found["models"] == ["first", "second", "unselected"] and len(server.calls) == 1
        server.calls.clear()
        expect("ai-config", dict(chat, op="save", catalog_id=ticket), h, 409)
        save = dict(chat, op="save", catalog_id=ticket, checked_models=["first", "second"])
        for invalid in [["unknown"], ["first", "first"], [""], ["second", "unknown"]]:
            expect("ai-config", dict(save, checked_models=invalid), h, 409)
        expect("ai-config", dict(save, checked_models="first"), h, 400)
        expect("ai-config", dict(save, protocol="chat"), h, 409)
        expect("ai-config", dict(save, base_url=url + "/different"), h, 409)
        expect("ai-config", dict(save, catalog_id=fresh()), h, 409)
        expect("ai-config", dict(save, catalog=found), h, 400)
        assert not list((root / "catalog-profile").rglob("ai-*.json"))
        active = expect("ai-config", save, h)
        assert active["profiles"][0]["checked_models"] == ["first", "second"]
        assert "catalog" not in str(active) and "unselected" not in str(active)
        expect("ai-config", dict(op="choices"), CLIENT, 412)
        assert expect("ai-config", dict(op="choices"), h)["profiles"] == active["profiles"]
        assert not any(b"unselected" in file.read_bytes() for file in (root / "catalog-profile").rglob("ai-*.json"))
        same = expect("ai-config", dict(chat, op="save"), h)
        assert same == active
        book, note = fresh(), fresh()
        for key in [book, note]:
            content = dict(kind="book") if key == book else dict(kind="note", text="catalog fixture")
            change = dict(op="create", id=key, book=book, title="fixture", content=content)
            expect("run", dict(request=fresh(), command=dict(op="apply", change=change)), h)
        review = dict(book=book, prompt="why?", context=dict(sources=[dict(id=note, rev=1)]))
        first = expect("preview", review, h)
        assert first["model"] == "first"
        expect("ai-config", switch, CLIENT, 412)
        expect("ai-config", dict(switch, api_key=DRAFT), h, 400)
        for changes in [dict(model="unknown"), dict(model="unselected"), dict(base_url=url), dict(protocol="chat")]:
            expect("ai-config", {**switch, **changes}, h, 409)
        assert expect("ai-config", dict(op="get"), h) == active
        updated = expect("ai-config", switch, h)
        assert updated["model"] == "second" and updated["endpoint"] == chat["base_url"] + "/responses"
        expect("ask", dict(request=first["request"], allow_cloud=True), h, 409)
        assert expect("preview", review, h)["model"] == "second"
        assert not server.calls
        images = expect("ai-config", dict(image, op="models"), h)
        expect("ai-config", dict(image, op="save", catalog_id=images["catalog_id"], checked_models=["first"]), h)
        expect("ai-config", dict(image, op="switch"), h, 409)
        assert len(expect("ai-config", dict(op="choices"), h)["profiles"]) == 1
        assert expect("ai-config", dict(op="get"), h)["model"] == "second"
        assert len(server.calls) == 1
        server.calls.clear()

    with workbench(binary, db, env) as session:
        h = credentials(session)
        status = expect("status", {}, CLIENT)
        assert status["model"] == "second" and status["model_in_menu"]
        menu = expect("ai-config", dict(op="choices"), h)
        assert menu["model"] == "second" and menu["profiles"][0]["checked_models"] == ["first", "second"]
        expect("ai-config", dict(switch, model="unselected"), h, 409)
        expect("ai-config", save, h, 409)  # discovery tickets die with the session
        assert expect("ai-config", dict(switch, model="first"), h)["model"] == "first"
        expect("ai-config", dict(other, op="save", checked_models=["manual"]), h)
        assert expect("ai-config", switch, h)["model"] == "second"
        assert expect("ai-config", dict(other, op="switch"), h)["provider"] == "deepseek"
        assert expect("ai-config", dict(op="image-get"), h)["model"] == "first"
        changed = expect("ai-config", dict(chat, op="save", protocol="chat"), h)
        assert not any(v.get("checked_models") for v in changed["profiles"] if v["provider"] == "openai")
        assert not server.calls
        gemini = dict(chat, protocol="gemini", base_url=url + "/gemini/v1/models/fixture:generateContent",
                      model="fixture")
        result = expect("ai-config", dict(gemini, op="models"), h)
        expect("ai-config", dict(gemini, op="save", catalog_id=result["catalog_id"], checked_models=["fixture", "next"]), h)
        native = expect("ai-config", dict(gemini, op="switch", model="next"), h)
        assert native["endpoint"] == url + "/gemini/v1/models/next:generateContent"
        assert len(server.calls) == 2
        server.calls.clear()
        large = dict(chat, base_url=url + "/large", model="manual")
        result = expect("ai-config", dict(large, op="models"), h)
        assert result["truncated"] and len(result["models"]) == 4096
        selection = dict(large, op="save", catalog_id=result["catalog_id"])
        expect("ai-config", dict(selection, checked_models=result["models"]), h)
        expect("ai-config", dict(selection, checked_models=["0", "4095"]), h)
        expect("ai-config", dict(large, op="switch", model="4095"), h)
        expect("ai-config", dict(large, op="switch"), h, 409)
        expect("ai-config", dict(large, op="switch", model="1"), h, 409)
        expect("ai-config", dict(large, op="save", checked_models=["0"]), h)
        expect("ai-config", dict(large, op="switch", model="4095"), h, 409)
        expect("ai-config", dict(large, op="save", checked_models=[]), h)
        assert [v["provider"] for v in expect("ai-config", dict(op="choices"), h)["profiles"]] == ["deepseek"]
        assert not expect("status", {}, CLIENT)["model_in_menu"]
        assert len(server.calls) == 1


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer((HOST, 0), Provider) as mock:
        mock.calls = []
        thread = Thread(target=mock.serve_forever, daemon=True)
        thread.start()
        try:
            verify(Path(sys.argv[1]).resolve(), Path(tmp), mock)
            verify_catalog(Path(sys.argv[1]).resolve(), Path(tmp), mock)
        finally:
            mock.shutdown()
            thread.join(timeout=5)
    print("PASS: discovery, five protocols, credential scope, checked models, quick switches and restart")
