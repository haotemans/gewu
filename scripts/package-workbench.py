"""Bundle a compiled Windows x64 host and both NSH targets in a portable ZIP."""
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
import argparse
import hashlib
import html
import json
import os
import shutil
import signal
import struct
import subprocess
import tempfile
from time import monotonic
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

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


REQUIRED = (
    "GEWU.exe", "gewu-workbench.exe", "nsh/app.json", "nsh/bundle.nshc",
    "web/index.html", "web/manifest.webmanifest", "Demo.cmd", "DemoWeb.cmd",
    "Start.cmd", "StartWeb.cmd", "LICENSE", "LUCIDE-LICENSE", "NSH-LICENSE", "WORKBENCH.md",
)
STANDALONE_MAGIC = b"GEWUBDL1"
STANDALONE_REQUIRED = ("gewu-ui.exe", "nsh/app.json", "nsh/bundle.nshc")


class Progress:
    def __init__(self, path):
        self.path = path
        self.data = {"version": 1, "state": "pending", "stages": []}

    def save(self):
        if self.path is None:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n",
                                         delete=False, dir=self.path.parent) as tmp:
            tmp_path = Path(tmp.name)
            try:
                json.dump(self.data, tmp, ensure_ascii=False, indent=2)
                tmp.write("\n")
            except BaseException:
                tmp.close()
                tmp_path.unlink(missing_ok=True)
                raise
        try:
            tmp_path.replace(self.path)
        finally:
            tmp_path.unlink(missing_ok=True)

    @contextmanager
    def stage(self, name):
        start = monotonic()
        item = {"name": name, "state": "running",
                "started_utc": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        self.data["state"] = "running"
        self.data["stages"].append(item)
        print(f"[package] {name}: start", flush=True)
        self.save()
        try:
            yield
        except BaseException as error:
            item.update(state="timeout" if isinstance(error, subprocess.TimeoutExpired) else "failed",
                        error=type(error).__name__)
            self.data["state"] = item["state"]
            raise
        else:
            item["state"] = "ok"
        finally:
            item["elapsed_s"] = round(monotonic() - start, 3)
            print(f"[package] {name}: {item['state']} ({item['elapsed_s']:.3f}s)", flush=True)
            self.save()


def run_nsh(executable, args, timeout):
    command = [executable, *args]
    tree = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {
        "start_new_session": True,
    }
    process = subprocess.Popen(command, cwd=client, **tree)
    try:
        code = process.wait(timeout=timeout)
    except BaseException:
        # Cargo/linkers can outlive nsh. Bound cleanup to this spawned tree.
        # The Actions step is an outer timeout even if Windows taskkill fails.
        try:
            if os.name == "nt":
                subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"],
                               timeout=10, check=False, stdout=subprocess.DEVNULL)
            else:
                os.killpg(process.pid, signal.SIGKILL)
        except (OSError, subprocess.TimeoutExpired):
            pass
        if process.poll() is None:
            process.kill()
            process.wait(timeout=10)
        raise
    if code != 0:
        raise subprocess.CalledProcessError(code, command)


def archive_tree(app, output):
    # Sort and normalize container metadata. Identical payload bytes produce
    # identical ZIPs on the same compressor; NSH/compiler output itself need
    # not be deterministic. Stream files, rather than loading EXEs into RAM.
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
        for path in sorted(app.rglob("*"), key=lambda p: p.relative_to(app).as_posix()):
            if path.is_symlink():
                raise ValueError(f"unexpected package symlink: {path.relative_to(app)}")
            if not path.is_file():
                continue
            name = path.relative_to(app).as_posix()
            info = ZipInfo(f"GEWU/{name}")  # Normalized DOS timestamp: 1980-01-01.
            info.compress_type = ZIP_DEFLATED
            info.create_system = 3  # Unix file mode independent of runner OS/umask.
            info.external_attr = (0o100755 if path.suffix.lower() == ".exe" else 0o100644) << 16
            info.file_size = path.stat().st_size
            with path.open("rb") as src, archive.open(info, "w") as dst:
                shutil.copyfileobj(src, dst)


def require_x64_pe(file):
    if file.read(2) != b"MZ":
        raise ValueError("not a Windows PE executable")
    file.seek(0x3C)
    offset = file.read(4)
    if len(offset) != 4:
        raise ValueError("truncated Windows PE header")
    offset, = struct.unpack("<I", offset)
    if not 0x40 <= offset <= 1024 * 1024:
        raise ValueError("invalid Windows PE header offset")
    file.seek(offset)
    if file.read(6) != b"PE\0\0\x64\x86":
        raise ValueError("not a Windows x64 PE executable")


def digest(data):
    h = hashlib.sha256()
    for chunk in iter(lambda: data.read(1024 * 1024), b""):
        h.update(chunk)
    return h.hexdigest()


def sha256(path):
    with path.open("rb") as data:
        return digest(data)


def verify_desktop_lifecycle(archive, prefix=""):
    # NSH 0.11.1 needs this grant to exit after the last window closes.
    # Otherwise the host can keep the local library and port open.
    name = prefix + "nsh/capabilities.json"
    try:
        caps = json.loads(archive.read(name))
    except KeyError as error:
        raise ValueError(f"missing desktop capabilities: {name}") from error
    if not isinstance(caps, dict) or caps.get("application") is not True:
        raise ValueError(f"missing NSH application capability in {name}")


def verify_archive(output, expected_host_sha256):
    with ZipFile(output) as archive:
        if bad := archive.testzip():
            raise ValueError(f"invalid ZIP CRC: {bad}")
        verify_desktop_lifecycle(archive, "GEWU/")
        for filename in REQUIRED:
            if archive.getinfo(f"GEWU/{filename}").file_size == 0:
                raise ValueError(f"empty package member: {filename}")
        for filename in ("GEWU.exe", "gewu-workbench.exe"):
            with archive.open(f"GEWU/{filename}") as executable:
                require_x64_pe(executable)
        with archive.open("GEWU/gewu-workbench.exe") as actual:
            if digest(actual) != expected_host_sha256:
                raise ValueError("packaged host differs from the supplied executable")


def build_standalone_exe(stub, ui_app, output):
    with tempfile.NamedTemporaryFile(delete=False, dir=output.parent, suffix=".payload.zip") as tmp_zip:
        payload_path = Path(tmp_zip.name)
    with tempfile.NamedTemporaryFile(delete=False, dir=output.parent, suffix=".exe.tmp") as staged:
        staged_path = Path(staged.name)
    try:
        with ZipFile(payload_path, "w", compression=ZIP_DEFLATED) as archive:
            for path in sorted(ui_app.rglob("*"), key=lambda p: p.relative_to(ui_app).as_posix()):
                if path.is_symlink():
                    raise ValueError(f"unexpected package symlink: {path.relative_to(ui_app)}")
                if not path.is_file():
                    continue
                rel = path.relative_to(ui_app).as_posix()
                if rel == "GEWU.exe":
                    name = "gewu-ui.exe"
                elif rel.startswith("nsh/"):
                    name = rel
                else:
                    continue
                info = ZipInfo(name)
                info.compress_type = ZIP_DEFLATED
                info.create_system = 3
                info.external_attr = (0o100755 if path.suffix.lower() == ".exe" else 0o100644) << 16
                info.file_size = path.stat().st_size
                with path.open("rb") as src, archive.open(info, "w") as dst:
                    shutil.copyfileobj(src, dst)

        payload_hash = hashlib.sha256()
        payload_len = 0
        with staged_path.open("wb") as dst:
            with stub.open("rb") as src:
                shutil.copyfileobj(src, dst)
            with payload_path.open("rb") as src:
                for chunk in iter(lambda: src.read(1024 * 1024), b""):
                    payload_hash.update(chunk)
                    payload_len += len(chunk)
                    dst.write(chunk)
            dst.write(struct.pack("<Q", payload_len))
            dst.write(payload_hash.digest())
            dst.write(STANDALONE_MAGIC)

        verify_standalone_exe(staged_path)
        staged_path.replace(output)
    finally:
        payload_path.unlink(missing_ok=True)
        staged_path.unlink(missing_ok=True)


def verify_standalone_exe(path):
    with path.open("rb") as exe:
        require_x64_pe(exe)
        exe.seek(0, os.SEEK_END)
        total = exe.tell()
        trailer_len = 8 + 32 + 8
        if total < trailer_len:
            raise ValueError("truncated standalone executable")
        exe.seek(total - trailer_len)
        trailer = exe.read(trailer_len)
        if trailer[40:48] != STANDALONE_MAGIC:
            raise ValueError("missing standalone bundle magic")
        payload_len, = struct.unpack("<Q", trailer[0:8])
        expected_hash = trailer[8:40]
        if payload_len == 0 or payload_len + trailer_len > total:
            raise ValueError("invalid standalone payload length")
        exe.seek(total - trailer_len - payload_len)
        payload = exe.read(payload_len)
    if hashlib.sha256(payload).digest() != expected_hash:
        raise ValueError("standalone payload checksum mismatch")
    with tempfile.TemporaryFile() as buf:
        buf.write(payload)
        buf.seek(0)
        with ZipFile(buf) as archive:
            if bad := archive.testzip():
                raise ValueError(f"invalid standalone ZIP CRC: {bad}")
            verify_desktop_lifecycle(archive)
            for filename in STANDALONE_REQUIRED:
                if archive.getinfo(filename).file_size == 0:
                    raise ValueError(f"empty standalone member: {filename}")
            with archive.open("gewu-ui.exe") as ui_exe:
                require_x64_pe(ui_exe)


def assemble(app, web, host):
    shutil.copytree(web, app / "web", ignore=shutil.ignore_patterns("*.gz", "*.br"))
    set_web_title(app / "web")
    shutil.copyfile(host, app / "gewu-workbench.exe")
    for file in [root / "LICENSE", client / "LUCIDE-LICENSE",
                 client / "NSH-LICENSE", root / "docs/WORKBENCH.md"]:
        shutil.copy(file, app)
    for demo in (True, False):
        for web in (True, False):
            name = ("Demo" if demo else "Start") + ("Web" if web else "")
            (app / (name + ".cmd")).write_bytes(
                launcher(demo, web).replace("\n", "\r\n").encode("ascii"))


def paths_overlap(first, second):
    # Catch ordinary aliases before building or writing anything. This is not
    # race protection against another process rearranging the directories.
    if first.resolve() == second.resolve():
        return True
    try:
        return first.samefile(second)
    except FileNotFoundError:
        return False


def package():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host", type=Path)
    parser.add_argument("output", type=Path, help="archive path without .zip")
    parser.add_argument("--timings", type=Path, help="write incremental stage telemetry")
    parser.add_argument("--standalone", type=Path, help="gewu-standalone.exe stub for single-file output")
    parser.add_argument("--standalone-out", type=Path, help="output path for single-file GEWU.exe")
    parser.add_argument("--windows-timeout", type=int, default=1500, metavar="SECONDS")
    parser.add_argument("--web-timeout", type=int, default=300, metavar="SECONDS")
    args = parser.parse_args()
    if not args.host.is_file():
        parser.error("missing gewu-workbench.exe")
    if bool(args.standalone) != bool(args.standalone_out):
        parser.error("--standalone and --standalone-out must be supplied together")
    if args.standalone and not args.standalone.is_file():
        parser.error("missing gewu-standalone.exe")
    if not 1 <= args.windows_timeout <= 3600 or not 1 <= args.web_timeout <= 3600:
        parser.error("target timeouts must be in 1..3600 seconds")
    output = Path(str(args.output) + ".zip")
    try:
        if paths_overlap(output, args.host):
            parser.error("the ZIP output must not overwrite the input Windows host")
        if args.standalone_out and (
            paths_overlap(args.standalone_out, args.host)
            or paths_overlap(args.standalone_out, args.standalone)
            or paths_overlap(args.standalone_out, output)
        ):
            parser.error("--standalone-out must not overwrite inputs or the ZIP output")
        if args.timings and (
            paths_overlap(args.timings, args.host)
            or paths_overlap(args.timings, output)
            or (args.standalone and paths_overlap(args.timings, args.standalone))
            or (args.standalone_out and paths_overlap(args.timings, args.standalone_out))
        ):
            parser.error("--timings must not overwrite the host or a ZIP")
    except (OSError, RuntimeError) as error:
        parser.error(f"cannot validate package paths: {error}")
    nsh = shutil.which("nsh")
    if not nsh:
        parser.error("nsh executable not found")
    host_sha256 = sha256(args.host)
    progress = Progress(args.timings)
    progress.data["inputs"] = {
        "host_sha256": host_sha256, "nsh_cli_sha256": sha256(Path(nsh)),
        "runtime_override": bool(os.environ.get("NSH_RUNTIME")),
    }
    progress.data["timeout_s"] = {"nsh_windows": args.windows_timeout, "nsh_web": args.web_timeout}
    with tempfile.TemporaryDirectory() as temp:
        base = Path(temp)
        app = base / "win/GEWU"
        for target, folder, extra, timeout in [
            ("windows", "win", [], args.windows_timeout),
            ("web", "web", ["--shared-runtime"], args.web_timeout),
        ]:
            with progress.stage("nsh_" + target):
                run_nsh(nsh, ["package", "--target", target, *extra, "-o", str(base / folder)], timeout)
        with progress.stage("assemble"):
            assemble(app, base / "web/GEWU", args.host)
        if args.standalone and args.standalone_out:
            with progress.stage("standalone_exe"):
                args.standalone_out.parent.mkdir(parents=True, exist_ok=True)
                build_standalone_exe(args.standalone, app, args.standalone_out)
                progress.data["standalone_sha256"] = sha256(args.standalone_out)
                progress.data["standalone_bytes"] = args.standalone_out.stat().st_size
        # Validate before replacing any existing archive.
        output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(delete=False, dir=output.parent, suffix=".zip.tmp") as staged:
            staged_path = Path(staged.name)
        try:
            with progress.stage("archive"):
                archive_tree(app, staged_path)
            with progress.stage("verify_archive"):
                verify_archive(staged_path, host_sha256)
                progress.data["archive_sha256"] = sha256(staged_path)
                progress.data["archive_bytes"] = staged_path.stat().st_size
                staged_path.replace(output)
        finally:
            staged_path.unlink(missing_ok=True)
    progress.data["state"] = "ok"
    progress.save()


if __name__ == "__main__":
    package()
