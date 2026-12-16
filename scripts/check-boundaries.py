"""Validate production dependencies including optional edges, then the offline builds."""
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def cargo(*args):
    return subprocess.check_output(["cargo", *args, "--locked"], cwd=ROOT, text=True)


# Every local edge must have an owner. Test-only fixtures may use other layers.
allowed = {
    "workbench": {"engine"},
    "research": set(),
    "context": {"storage","document"},
    "core": set(), "chat": set(), "identity": set(), "knowledge": set(), "sync": set(),
    "document": {"core"},
    "permission": {"document"},
    "storage": {"document", "knowledge"},
    "progress": {"storage", "identity"},
    "backup": {"storage"},
    "agent": {"storage"},
    "studio": {"storage", "document"},
    "engine": {"context", "research", "core", "document", "storage", "studio", "permission",
               "agent", "chat", "backup", "sync"},
    "server-host": {"engine", "identity"},
    "cloud": {"engine"},
    "cli": {"engine", "cloud", "server-host"},
}

packages = json.loads(cargo("metadata", "--format-version", "1", "--no-deps"))["packages"]
for package in packages:
    name = package["name"].removeprefix("gewu-")
    deps = {d["name"] for d in package["dependencies"] if d["kind"] != "dev"}
    local = {d.removeprefix("gewu-") for d in deps if d.startswith("gewu-")}
    if name not in allowed or local - allowed[name]:
        raise SystemExit(f"Review dependency boundary for {name}: {local}")
    if name == "engine":
        forbidden = {"axum", "reqwest", "tokio", "keyring", "argon2", "zstd", "chacha20poly1305"}
        if deps & forbidden or any(t["kind"] == ["bin"] for t in package["targets"]):
            raise SystemExit("Engine must not own a transport, credentials, crypto or a binary")
    if name in {"server-host", "cli", "cloud", "workbench"} and "rusqlite" in deps:
        raise SystemExit(f"{name} must use Engine for database access")

for name in ("gewu-cli", "gewu-engine", "gewu-progress"):
    tree = cargo("tree", "-p", name, "-e", "normal", "--prefix", "none")
    deps = {line.split()[0] for line in tree.splitlines()}
    forbidden = {"reqwest", "axum", "tokio", "gewu-chat", "gewu-identity", "zstd", "argon2"}
    if name == "gewu-progress":
        forbidden |= {"gewu-document", "gewu-knowledge", "gewu-engine"}
    if forbidden & deps:
        raise SystemExit(f"Unexpected offline dependencies for {name}: {forbidden & deps}")
print(f"PASS: {len(packages)} package boundaries and three offline dependency trees")
