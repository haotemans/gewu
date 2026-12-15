"""Bundle a compiled Windows x64 host and both NSH targets in a portable ZIP."""
from pathlib import Path
import argparse
import html
import json
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
client = root / "clients/workbench"


def launcher(demo, web):
    database = "example.sqlite" if demo else "workspace.sqlite"
    flags = "--demo " if demo else ""
    flags += "--web web" if web else "--desktop"
    return rf"""@echo off
cd /d "%~dp0"
if not exist "%LOCALAPPDATA%\GEWU" mkdir "%LOCALAPPDATA%\GEWU"
"%~dp0gewu-workbench.exe" "%LOCALAPPDATA%\GEWU\{database}" {flags}
if errorlevel 1 pause
"""


def set_web_title(web):
    # NSH generates the web title from the package name instead of the window title.
    config = json.loads((client / "nsh.json").read_text(encoding="utf-8"))
    title = config["window"]["title"]
    index = web / "index.html"
    page = index.read_text(encoding="utf-8")
    page = page.replace(f"<title>{html.escape(config['name'])}</title>",
                        f"<title>{html.escape(title)}</title>")
    page = page.replace(f"{config['name']} needs JavaScript.", "请启用 JavaScript 以打开工作空间。")
    index.write_text(page, encoding="utf-8")
    manifest = web / "manifest.webmanifest"
    data = json.loads(manifest.read_text(encoding="utf-8"))
    data.update(name=title, short_name=title)
    manifest.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def package():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host", type=Path)
    parser.add_argument("output", type=Path, help="archive path without .zip")
    args = parser.parse_args()
    if not args.host.is_file():
        parser.error("missing gewu-workbench.exe")
    with tempfile.TemporaryDirectory() as temp:
        base = Path(temp)
        app = base / "win/GEWU"
        for target, folder, extra in [
            ("windows", "win", []), ("web", "web", ["--shared-runtime"])
        ]:
            subprocess.run(["nsh", "package", "--target", target, *extra,
                            "-o", str(base / folder)], cwd=client, check=True)
        shutil.copytree(base / "web/GEWU", app / "web",
                        ignore=shutil.ignore_patterns("*.gz", "*.br"))
        set_web_title(app / "web")
        shutil.copyfile(args.host, app / "gewu-workbench.exe")
        for file in [root / "LICENSE", client / "LUCIDE-LICENSE",
                     client / "NSH-LICENSE", root / "docs/WORKBENCH.md"]:
            shutil.copy(file, app)
        for demo in (True, False):
            for web in (True, False):
                name = ("Demo" if demo else "Start") + ("Web" if web else "")
                (app / (name + ".cmd")).write_bytes(
                    launcher(demo, web).replace("\n", "\r\n").encode("ascii"))
        shutil.make_archive(str(args.output), "zip", base / "win", "GEWU")


if __name__ == "__main__":
    package()
