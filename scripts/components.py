"""Build a private, replaceable GEWU installation. Never manage user workspaces."""
import argparse
import hashlib
import json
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


def targets(selected):
    """One dependency resolver for both the offline plan and the real build."""
    yield "cli", "gewu-engine", selected & FLAGS
    progress = set()
    if "progress-sync" in selected:
        progress.add("sync")
    if selected & {"server", "progress-server"}:
        progress.add("server")
    if progress or "progress" in selected:
        yield "progress", "gewu-progress", progress
    if "progress-server" in selected:
        yield "progress", "gewu-progress-server", {"server"}
    if "chat-server" in selected:
        yield "chat", "gewu-server", {"server"}
    if "citation" in selected:
        yield "core", "gewu-citation", set()


def verified(prefix):
    file = prefix / MANIFEST
    if prefix.is_symlink() or file.is_symlink() or not file.is_file():
        raise SystemExit("Use a dedicated GEWU installation directory")
    try:
        state = json.loads(file.read_text(encoding="utf-8"))
    except (ValueError, OSError) as exc:
        raise SystemExit("Cannot read installation manifest") from exc
    if not isinstance(state, dict) or state.get("format") != "gewu-components-v1":
        raise SystemExit("Unknown installation format")
    features = state.get("features")
    if (not isinstance(features, list) or any(f not in COMPONENTS for f in features)
            or len(features) != len(set(features))):
        raise SystemExit("Invalid component selection in manifest")
    if not isinstance(state.get("files"), dict):
        raise SystemExit("Invalid file map in manifest")
    names = set(state["files"])
    expected = {binary for _, binary, _ in targets(set(features))}
    if names != expected and names != {name + ".exe" for name in expected}:
        raise SystemExit("Component selection and file map do not match")
    if {p.name for p in prefix.iterdir()} != names | {MANIFEST}:
        raise SystemExit("Unmanaged files in installation, refusing to replace")
    for name in names:
        p = prefix/name
        if p.is_symlink() or not p.is_file() or digest(p) != state["files"][name]:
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
    p.add_argument("action", choices=["plan", "install", "upgrade", "list", "uninstall"])
    p.add_argument("--prefix", type=Path, help="Installation directory (optional for plan)")
    p.add_argument("--with", dest="features", choices=COMPONENTS, nargs="*")
    p.add_argument("--debug", action="store_true")
    args = p.parse_args()
    if args.prefix is None and args.action != "plan":
        p.error("--prefix is required for this action")
    prefix = args.prefix.expanduser().absolute() if args.prefix else None
    if prefix and (prefix.is_symlink() or args.action == "install" and prefix.exists()):
        p.error("Choose a new directory for install, or upgrade an existing installation")
    state = {}
    if args.action not in ("install", "plan") or (prefix and prefix.exists()):
        state = verified(prefix)
    if args.action == "list":
        print(json.dumps(state, indent=2))
        return
    selected = set(args.features if args.features is not None else state.get("features", []))
    if args.action == "plan":
        current = set(state.get("features", []))
        print(json.dumps({
            "format": "gewu-component-plan-v1",
            "features": sorted(selected),
            "added": sorted(selected - current),
            "removed": sorted(current - selected),
            "installed_bytes": sum((prefix / name).stat().st_size for name in state.get("files", {})),
            "targets": [{"package": "gewu-" + package, "binary": binary, "features": sorted(flags)}
                        for package, binary, flags in targets(selected)],
        }, indent=2))
        return
    prefix.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=prefix.parent) as temp:
        stage, previous = Path(temp)/"stage", Path(temp)/"old"
        if args.action != "uninstall":
            stage.mkdir()
            for package, binary, features in targets(selected):
                build(stage, package, binary, features, args.debug)
            files = {f.name:digest(f) for f in stage.iterdir()}
            manifest = dict(format="gewu-components-v1",features=sorted(selected),files=files)
            (stage/MANIFEST).write_text(json.dumps(manifest),encoding="utf-8")
            verified(stage)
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
