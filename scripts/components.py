"""Build a private, replaceable GEWU installation. Never manage user workspaces."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
FLAGS = {"ai", "scholar", "sync", "backup", "media", "mcp", "server"}
COMPONENTS = sorted(FLAGS | {"progress", "progress-sync", "progress-server", "chat-server", "citation"})
MANIFEST = "components.json"


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def verified(prefix):
    file = prefix / MANIFEST
    if prefix.is_symlink() or file.is_symlink() or not file.is_file():
        raise SystemExit("Use a dedicated GEWU installation directory")
    state = json.loads(file.read_text(encoding="utf-8"))
    if state.get("format") != "gewu-components-v1":
        raise SystemExit("Unknown installation format")
    names = set(state["files"])
    if {p.name for p in prefix.iterdir()} != names | {MANIFEST}:
        raise SystemExit("Unmanaged files in installation, refusing to replace")
    allowed = {"gewu-engine", "gewu-progress", "gewu-progress-server", "gewu-server", "gewu-citation"}
    for name in names:
        p = prefix/name
        if name.removesuffix(".exe") not in allowed or p.is_symlink() or not p.is_file() or digest(p) != state["files"][name]:
            raise SystemExit("Modified file, refusing to replace: "+name)
    return state


def build(stage, package, binary, features, debug):
    cmd = ["cargo", "build", "--locked", "--message-format=json-render-diagnostics",
           "-p", "gewu-"+package, "--bin", binary]
    if not debug:
        cmd.append("--release")
    if features:
        cmd.extend(["--features", ",".join(sorted(features))])
    messages = subprocess.check_output(cmd, cwd=ROOT, text=True)
    files = [Path(m["executable"]) for m in map(json.loads, messages.splitlines()) if m.get("executable")]
    src, = files
    shutil.copy2(src, stage / src.name)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("action", choices=["install","upgrade","list","uninstall"])
    p.add_argument("--prefix", required=True, type=Path)
    p.add_argument("--with", dest="features", choices=COMPONENTS, nargs="*")
    p.add_argument("--debug", action="store_true")
    args = p.parse_args()
    prefix = args.prefix.expanduser().absolute()
    if prefix.is_symlink() or args.action == "install" and prefix.exists():
        p.error("Choose a new directory for install, or upgrade an existing installation")
    state = verified(prefix) if args.action != "install" else {}
    if args.action == "list":
        print(json.dumps(state, indent=2))
        return
    selected = set(args.features if args.features is not None else state.get("features", []))
    prefix.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=prefix.parent) as temp:
        stage, previous = Path(temp)/"stage", Path(temp)/"old"
        if args.action != "uninstall":
            stage.mkdir()
            build(stage,"cli","gewu-engine",selected & FLAGS,args.debug)
            progress = set()
            if "progress-sync" in selected:
                progress.add("sync")
            if selected & {"server","progress-server"}:
                progress.add("server")
            if progress or "progress" in selected:
                build(stage,"progress","gewu-progress",progress,args.debug)
            if "progress-server" in selected:
                build(stage,"progress","gewu-progress-server",{"server"},args.debug)
            if "chat-server" in selected:
                build(stage,"chat","gewu-server",{"server"},args.debug)
            if "citation" in selected:
                build(stage,"core","gewu-citation",set(),args.debug)
            files = {f.name:digest(f) for f in stage.iterdir()}
            manifest = dict(format="gewu-components-v1",features=sorted(selected),files=files)
            (stage/MANIFEST).write_text(json.dumps(manifest),encoding="utf-8")
        if state:
            if state != verified(prefix):
                raise SystemExit("Installation changed while building")
            prefix.rename(previous)
        if args.action != "uninstall":
            try:
                stage.rename(prefix)
            except OSError:
                if previous.exists():
                    previous.rename(prefix)
                raise
    print(args.action, prefix)


if __name__ == "__main__":
    main()
