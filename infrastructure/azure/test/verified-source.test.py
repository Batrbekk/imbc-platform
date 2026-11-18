#!/usr/bin/env python3
"""Offline proof of the pinned Azure archive path, with real Git and rsync."""
import hashlib
import io
import os
from pathlib import Path
import pwd
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest


DEPLOY = Path(__file__).resolve().parents[1] / "vm-deploy.sh"
REQUIRED = (
    "compose.yaml", "compose.azure.yaml", ".env.example", "infrastructure/azure/Caddyfile",
    "infrastructure/azure/sync-realm.py", "infrastructure/azure/check-file-deploy-state.py",
)


@unittest.skipIf(os.geteuid() == 0 or shutil.which("rsync") is None, "requires non-root and rsync")
class VerifiedSource(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory(prefix="imbc-verified-source-")
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).resolve()
        name = pwd.getpwuid(os.geteuid()).pw_name
        self.app = self.root / "home" / name / "imbc-platform"
        self.gates = self.root / "var/lib/imbc-release-gates"
        self.stage = self.root / "var/lib/imbc-release-source"
        bin_dir = self.root / "bin"
        for path, mode in ((self.app, 0o700), (self.gates, 0o700), (self.stage, 0o711),
                           (bin_dir, 0o700), (self.root / "run", 0o700)):
            path.mkdir(mode=mode, parents=True)
            path.chmod(mode)
        (self.app / ".env").write_text("FIXTURE_ONLY\n")
        (self.app / "old-file").write_text("untouched\n")
        (self.app / ".deployed-source-commit").write_text("previous\n")
        (bin_dir / "python3").symlink_to(sys.executable)
        (bin_dir / "rsync").symlink_to(shutil.which("rsync"))
        self.stub("stat", 'exec python3 -c \'import os, pwd, sys; print(pwd.getpwuid(os.stat(sys.argv[1]).st_uid).pw_name)\' "$3"')
        self.stub("flock", '[[ "$1/$2" == -n/9 ]]')
        self.stub("curl", ': >"$IMBC_DEPLOY_ROOT/unexpected-curl"; exit 9')
        self.stub("docker", 'printf "%s\\n" "$*" >>"$IMBC_DEPLOY_ROOT/docker"; [[ "$*" == "--host=unix:///run/docker.sock compose version" ]]')
        self.repo = self.root / "repo"
        self.repo.mkdir()
        for name in REQUIRED + ("new-file",):
            p = self.repo / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("new\n" if not name.endswith("check-file-deploy-state.py") else
                         "raise SystemExit('synthetic guarded refusal')\n")
        self.git("init", "-q")
        self.git("add", "--", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "fixture")
        self.revision = self.git("rev-parse", "HEAD").decode().strip()
        self.archive = self.gates / (self.revision + ".tar.gz")
        self.store(self.git("-c", "tar.umask=0022", "archive", "--format=tar.gz", "--prefix=imbc/", self.revision))

    def stub(self, name, source):
        executable = self.root / "bin" / name
        executable.write_text("#!/usr/bin/env bash\n" + source + "\n")
        executable.chmod(0o755)

    def git(self, *args):
        return subprocess.check_output(["git", "-C", self.repo, *args], stderr=subprocess.DEVNULL)

    def store(self, value):
        self.archive.write_bytes(value)
        self.archive.chmod(0o600)
        self.digest = hashlib.sha256(value).hexdigest()

    def run_mode(self, mode="verified-preview", digest=None):
        args = ["bash", str(DEPLOY), mode, self.revision, digest or self.digest]
        if mode == "verified":
            args.append("dev.example.test")
        result = subprocess.run(args, env=dict(os.environ, IMBC_DEPLOY_ROOT=str(self.root)),
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(list(self.stage.iterdir()), [], result.stdout + result.stderr)
        self.assertEqual((self.app / ".env").read_text(), "FIXTURE_ONLY\n")
        self.assertEqual((self.app / "old-file").read_text(), "untouched\n")
        self.assertEqual((self.app / ".deployed-source-commit").read_text(), "previous\n")
        self.assertFalse((self.app / "new-file").exists())
        self.assertFalse((self.root / "unexpected-curl").exists())
        return result

    def test_preview_accepts_exact_archive_and_does_not_touch_app_or_docker(self):
        result = self.run_mode()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("будет удалено: 1", result.stdout)
        self.assertNotIn("old-file", result.stdout)
        self.assertNotIn("new-file", result.stdout)
        self.assertIn(f"IMBC_PREVIEW_RESULT=ok revision={self.revision}", result.stdout)
        self.assertFalse((self.root / "docker").exists())

    def test_unapproved_bytes_and_nonprivate_archive_refused(self):
        result = self.run_mode(digest="0" * 64)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("IMBC_PREVIEW_RESULT=failed step=source", result.stdout)
        self.archive.chmod(0o640)
        self.assertNotEqual(self.run_mode().returncode, 0)
        self.assertFalse((self.root / "docker").exists())

    def test_matching_hash_still_refuses_wrong_commit_traversal_and_links(self):
        for kind in ("wrong-commit", "traversal", "symlink"):
            with self.subTest(kind=kind):
                data = io.BytesIO()
                with tarfile.open(fileobj=data, mode="w:gz", format=tarfile.PAX_FORMAT,
                                  pax_headers={"comment": "f" * 40 if kind == "wrong-commit" else self.revision}) as source:
                    item = tarfile.TarInfo("imbc/../outside" if kind == "traversal" else "imbc/entry")
                    item.mode = 0o644
                    if kind == "symlink":
                        item.type = tarfile.SYMTYPE
                        item.linkname = "/etc/passwd"
                    source.addfile(item)
                self.store(data.getvalue())
                result = self.run_mode()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("failed step=source", result.stdout)

    def test_verified_mode_stops_at_file_transition_guard(self):
        result = self.run_mode("verified")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("synthetic guarded refusal", result.stdout)
        self.assertIn("IMBC_DEPLOY_RESULT=failed step=file-cutover-check", result.stdout)
        self.assertEqual((self.root / "docker").read_text(), "--host=unix:///run/docker.sock compose version\n")


if __name__ == "__main__":
    unittest.main()
