"""Exercise the user-facing installer offline, without Cargo, a workspace or cloud credentials."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

CLI = Path(__file__).resolve().with_name("components.py")


class ComponentPlan(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.prefix = self.root / "bin"

    def cli(self, *args, ok=True):
        result = subprocess.run(
            [sys.executable, "-B", CLI, *args], cwd=self.root,
            env={**os.environ, "PATH": ""}, text=True, capture_output=True,
        )
        self.assertEqual(result.returncode == 0, ok, result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        return result.stdout if ok else result.stderr

    def fixture(self, suffix=""):
        self.prefix.mkdir()
        binary = self.prefix / ("gewu-engine" + suffix)
        binary.write_bytes(b"fixture")
        state = {"format": "gewu-components-v1", "features": ["backup"],
                 "files": {binary.name: hashlib.sha256(binary.read_bytes()).hexdigest()}}
        (self.prefix / "components.json").write_text(json.dumps(state), encoding="utf-8")
        return binary

    def test_local_only_is_default_and_never_creates_directory(self):
        plan = json.loads(self.cli("plan", "--prefix", self.prefix / "new"))
        self.assertEqual(plan["features"], [])
        self.assertEqual(plan["targets"], [
            {"package": "gewu-cli", "binary": "gewu-engine", "features": []},
        ])
        self.assertFalse(self.prefix.exists())
        self.assertIn("invalid choice", self.cli("plan", "--with", "wrong", ok=False))

    def test_server_and_progress_dependencies(self):
        plan = json.loads(self.cli("plan", "--with", "backup", "progress-server",
                                   "progress-sync", "chat-server", "citation", "server"))
        self.assertEqual([(t["binary"], t["features"]) for t in plan["targets"]], [
            ("gewu-engine", ["backup", "server"]), ("gewu-progress", ["server", "sync"]),
            ("gewu-progress-server", ["server"]), ("gewu-server", ["server"]),
            ("gewu-citation", []),
        ])
        server = json.loads(self.cli("plan", "--with", "server"))
        self.assertEqual([t["binary"] for t in server["targets"]], ["gewu-engine", "gewu-progress"])

    def test_existing_selection_or_replacement(self):
        binary = self.fixture(".exe")
        plan = json.loads(self.cli("plan", "--prefix", self.prefix))
        self.assertEqual(plan["features"], ["backup"])
        self.assertEqual(plan["installed_bytes"], len(b"fixture"))
        new = json.loads(self.cli("plan", "--prefix", self.prefix, "--with", "ai"))
        self.assertEqual((new["added"], new["removed"]), (["ai"], ["backup"]))
        self.assertEqual(binary.read_bytes(), b"fixture")
        self.assertEqual(json.loads(self.cli("list", "--prefix", self.prefix))["features"], ["backup"])

    def test_invalid_manifest_cannot_trigger_replacement_or_removal(self):
        binary = self.fixture()
        manifest = self.prefix / "components.json"
        state = json.loads(manifest.read_text(encoding="utf-8"))
        for features in (["wrong"], ["backup", "backup"], ["progress-server"], None):
            manifest.write_text(json.dumps(dict(state, features=features)), encoding="utf-8")
            for action in ("plan", "upgrade", "uninstall"):
                self.cli(action, "--prefix", self.prefix, ok=False)
                self.assertEqual(binary.read_bytes(), b"fixture")
        manifest.write_text("{", encoding="utf-8")
        self.assertIn("manifest", self.cli("plan", "--prefix", self.prefix, ok=False))

    def test_modified_binary_is_preserved(self):
        binary = self.fixture()
        binary.write_bytes(b"changed")
        self.assertIn("Modified file", self.cli("plan", "--prefix", self.prefix, ok=False))
        self.cli("uninstall", "--prefix", self.prefix, ok=False)
        self.assertEqual(binary.read_bytes(), b"changed")


if __name__ == "__main__":
    unittest.main()
