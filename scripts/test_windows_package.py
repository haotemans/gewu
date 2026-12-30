"""Cross-platform synthetic tests for the portable archive, not Windows execution."""
from contextlib import redirect_stderr
import importlib.util
import io
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

spec = importlib.util.spec_from_file_location("package_workbench", Path(__file__).with_name("package-workbench.py"))
package_workbench = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package_workbench)


def fake_pe(machine):
    data = bytearray(160)
    data[:2] = b"MZ"
    struct.pack_into("<I", data, 0x3C, 0x80)
    data[0x80:0x84] = b"PE\0\0"
    struct.pack_into("<H", data, 0x84, machine)
    return bytes(data)


class PortableArchive(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.host = self.root / "host.exe"
        self.host.write_bytes(fake_pe(0x8664))

    def pretend_nsh(self, executable, args, timeout):
        target = args[args.index("--target") + 1]
        output = Path(args[args.index("-o") + 1]) / "GEWU"
        self.assertGreater(timeout, 0)
        self.assertEqual(Path(executable).name, "fixture-nsh")
        if target == "windows":
            (output / "nsh").mkdir(parents=True)
            (output / "GEWU.exe").write_bytes(fake_pe(0x8664) + b"fixture")
            (output / "nsh/bundle.nshc").write_bytes(b"test")
            (output / "nsh/app.json").write_text("{}", encoding="utf-8")
            (output / "nsh/capabilities.json").write_text('{"application":true}', encoding="utf-8")
        else:
            self.assertIn("--shared-runtime", args)
            output.mkdir(parents=True)
            (output / "index.html").write_text("<title>GEWU</title>", encoding="utf-8")
            (output / "manifest.webmanifest").write_text("{}", encoding="utf-8")
            (output / "spare.js.br").write_bytes(b"not shipped")

    def invoke(self, side_effect):
        archive = self.root / "portable.zip"
        report = self.root / "timings.json"
        args = ["package-workbench.py", str(self.host), str(archive.with_suffix("")),
                "--timings", str(report)]
        executable = self.root / "fixture-nsh"
        executable.touch()
        with (
            patch.object(sys, "argv", args),
            patch.object(package_workbench, "run_nsh", side_effect=side_effect),
            patch.object(package_workbench.shutil, "which", return_value=str(executable)),
        ):
            package_workbench.package()
        return archive, report

    def test_complete_against_two_generated_trees(self):
        archive, report = self.invoke(self.pretend_nsh)
        first = archive.read_bytes()
        data = json.loads(report.read_text(encoding="utf-8"))
        self.assertEqual(data["state"], "ok")
        self.assertEqual(data["archive_sha256"], package_workbench.sha256(archive))
        self.assertEqual([s["name"] for s in data["stages"]],
                         ["nsh_windows", "nsh_web", "assemble", "archive", "verify_archive"])
        self.assertTrue(all(s["state"] == "ok" and s["elapsed_s"] >= 0 for s in data["stages"]))
        with ZipFile(archive) as bundle:
            self.assertEqual(bundle.namelist(), sorted(bundle.namelist()))
            self.assertEqual(set(info.date_time for info in bundle.infolist()), {(1980, 1, 1, 0, 0, 0)})
            self.assertNotIn("GEWU/web/spare.js.br", bundle.namelist())
            self.assertIn("工作空间", bundle.read("GEWU/web/index.html").decode("utf-8"))
            self.assertIn(b"\r\n", bundle.read("GEWU/DemoWeb.cmd"))
        self.invoke(self.pretend_nsh)
        self.assertEqual(first, archive.read_bytes())

    def test_timeout_records_failed_stage_without_replacing_output(self):
        archive = self.root / "portable.zip"
        report = self.root / "timings.json"
        archive.write_bytes(b"previous verified output")

        def timeout(exe, args, seconds):
            self.pretend_nsh(exe, args, seconds)
            if "web" in args:
                raise subprocess.TimeoutExpired(["nsh"], seconds)

        with self.assertRaises(subprocess.TimeoutExpired):
            self.invoke(timeout)
        self.assertEqual(archive.read_bytes(), b"previous verified output")
        data = json.loads(report.read_text(encoding="utf-8"))
        self.assertEqual(data["state"], "timeout")
        self.assertEqual([(s["name"], s["state"]) for s in data["stages"]],
                         [("nsh_windows", "ok"), ("nsh_web", "timeout")])
        self.assertNotIn("archive_sha256", data)

    def test_corrupt_architecture_is_not_published(self):
        def wrong_machine(exe, args, seconds):
            self.pretend_nsh(exe, args, seconds)
            if "windows" in args:
                (Path(args[args.index("-o") + 1]) / "GEWU/GEWU.exe").write_bytes(fake_pe(0xAA64))

        with self.assertRaisesRegex(ValueError, "x64"):
            self.invoke(wrong_machine)
        self.assertFalse((self.root / "portable.zip").exists())
        data = json.loads((self.root / "timings.json").read_text(encoding="utf-8"))
        self.assertEqual(data["stages"][-1]["name"], "verify_archive")
        self.assertEqual(data["stages"][-1]["state"], "failed")

    def test_legacy_process_exit_cannot_replace_application_lifecycle(self):
        def legacy(exe, args, seconds):
            self.pretend_nsh(exe, args, seconds)
            if "windows" in args:
                caps = Path(args[args.index("-o") + 1]) / "GEWU/nsh/capabilities.json"
                caps.write_text('{"process":{"exit":true}}', encoding="utf-8")

        with self.assertRaisesRegex(ValueError, "application capability"):
            self.invoke(legacy)
        self.assertFalse((self.root / "portable.zip").exists())

    def test_standalone_without_capabilities_preserves_previous_executable(self):
        ui = self.root / "GEWU"
        self.pretend_nsh("fixture-nsh", ["--target", "windows", "-o", str(self.root)], 1)
        (ui / "nsh/capabilities.json").unlink()
        target = self.root / "last-good.exe"
        target.write_bytes(b"previous verified output")
        with self.assertRaisesRegex(ValueError, "missing desktop capabilities"):
            package_workbench.build_standalone_exe(self.host, ui, target)
        self.assertEqual(target.read_bytes(), b"previous verified output")

    def assert_path_refusal(self, host, output, report, error):
        args = ["package-workbench.py", str(host), str(output), "--timings", str(report)]
        before = sorted(p.relative_to(self.root) for p in self.root.rglob("*"))
        with (
            patch.object(sys, "argv", args),
            patch.object(package_workbench.shutil, "which") as lookup,
            redirect_stderr(io.StringIO()) as stderr,
            self.assertRaises(SystemExit) as rejected,
        ):
            package_workbench.package()
        self.assertEqual(rejected.exception.code, 2)
        self.assertIn(error, stderr.getvalue())
        lookup.assert_not_called()
        self.assertEqual(before, sorted(p.relative_to(self.root) for p in self.root.rglob("*")))

    def test_output_collision_preserves_pe_input_and_does_not_create_telemetry(self):
        pe = self.root / "portable.zip"
        pe.write_bytes(fake_pe(0x8664))
        timings = self.root / "never-created" / "timings.json"
        self.assert_path_refusal(pe, pe.with_suffix(""), timings, "ZIP output")
        self.assertEqual(pe.read_bytes(), fake_pe(0x8664))
        self.assertFalse(timings.parent.exists())

    @unittest.skipIf(os.name == "nt", "Creating symlinks on Windows requires extra privileges")
    def test_output_collision_through_symlink_is_rejected(self):
        real = self.root / "real"
        real.mkdir()
        pe = real / "portable.zip"
        pe.write_bytes(fake_pe(0x8664))
        alias = self.root / "alias"
        alias.symlink_to(real, target_is_directory=True)
        self.assert_path_refusal(pe, alias / "portable", self.root / "unwritten.json", "ZIP output")
        self.assertEqual(pe.read_bytes(), fake_pe(0x8664))
        self.assertTrue(alias.is_symlink())

    def test_timing_collision_preserves_existing_host_and_zip(self):
        seal = self.root / "portable.zip"
        seal.write_bytes(b"previous verified ZIP")
        for report in (self.host, seal):
            with self.subTest(report=report.name):
                self.assert_path_refusal(self.host, seal.with_suffix(""), report, "--timings")
                self.assertEqual(self.host.read_bytes(), fake_pe(0x8664))
                self.assertEqual(seal.read_bytes(), b"previous verified ZIP")

    def test_standalone_single_exe_bundle(self):
        stub = self.root / "gewu-standalone.exe"
        stub.write_bytes(fake_pe(0x8664) + b"standalone-stub")
        standalone_out = self.root / "GEWU-single.exe"
        archive = self.root / "portable.zip"
        report = self.root / "timings.json"
        executable = self.root / "fixture-nsh"
        executable.touch()
        args = [
            "package-workbench.py", str(self.host), str(archive.with_suffix("")),
            "--standalone", str(stub), "--standalone-out", str(standalone_out),
            "--timings", str(report),
        ]
        with (
            patch.object(sys, "argv", args),
            patch.object(package_workbench, "run_nsh", side_effect=self.pretend_nsh),
            patch.object(package_workbench.shutil, "which", return_value=str(executable)),
        ):
            package_workbench.package()
        self.assertTrue(standalone_out.is_file())
        package_workbench.verify_standalone_exe(standalone_out)
        data = json.loads(report.read_text(encoding="utf-8"))
        self.assertEqual(data["standalone_sha256"], package_workbench.sha256(standalone_out))
        self.assertGreater(data["standalone_bytes"], stub.stat().st_size)

    @unittest.skipIf(os.name == "nt", "POSIX subprocess timeout smoke; Windows CI exercises real NSH")
    def test_deadline_on_actual_child(self):
        with self.assertRaises(subprocess.TimeoutExpired):
            package_workbench.run_nsh(sys.executable, ["-c", "import time; time.sleep(60)"], 0.1)


if __name__ == "__main__":
    unittest.main()
