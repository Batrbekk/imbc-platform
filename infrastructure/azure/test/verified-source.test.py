#!/usr/bin/env python3
"""Offline proof of the pinned Azure archive path, with real Git and rsync."""
import fcntl
import hashlib
import io
import json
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
GNU_RSYNC = shutil.which("rsync") and subprocess.check_output(["rsync", "--version"]).startswith(b"rsync  version ")
SERVER_ENV = """PUBLIC_URL=https://dev.example.test
PUBLIC_HOST=dev.example.test
COOKIE_SECURE=true
SESSION_COOKIE_NAME=__Host-imbc-session
DEVICE_COOKIE_NAME=__Host-imbc-device
KEYCLOAK_SSL_REQUIRED=external
MAILPIT_UI_AUTH=fixture-only
ADMIN_ALLOWED_IPS=203.0.113.7/32
"""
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
        self.stub("sha256sum", 'exec python3 -c \'import hashlib, sys; print(hashlib.file_digest(sys.stdin.buffer, "sha256").hexdigest(), " -")\'')
        self.stub("flock", '[[ "$1/$2" == -n/9 ]]')
        self.stub("curl", ': >"$IMBC_DEPLOY_ROOT/unexpected-curl"; exit 9')
        self.stub("docker", '''printf "%s\\n" "$*" >>"$IMBC_DEPLOY_ROOT/docker"
[[ -z "${COMPOSE_PROFILES-}${BUILDX_BUILDER-}${BUILDKIT_HOST-}" ]] || exit 12
case "$*" in
  '--host=unix:///run/docker.sock compose version') exit 0 ;;
  '--host=unix:///run/docker.sock buildx inspect default')
    printf 'Driver: docker\\nEndpoint: default\\n'; exit 0 ;;
  '--host=unix:///run/docker.sock compose --project-name imbc '* ) exit 0 ;;
esac
exit 9''')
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
        self.stage_fixture()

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

    def stage_fixture(self):
        self.revision = self.git("rev-parse", "HEAD").decode().strip()
        self.archive = self.gates / (self.revision + ".tar.gz")
        self.store(self.git("-c", "tar.umask=0022", "archive", "--format=tar.gz", "--prefix=imbc/", self.revision))

    def accept_guard(self):
        for name in ("check-file-deploy-state.py", "sync-realm.py"):
            (self.repo / "infrastructure/azure" / name).write_text(
                "import os\nassert 'PGBOSS_SCHEMA' not in os.environ\n")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qam", "accept guard")
        self.stage_fixture()

    def invoke(self, mode, digest=None, baseline=None, use_held_lock=False, inherited_fd=None):
        args = ["bash", str(DEPLOY), mode, self.revision, digest or self.digest]
        if mode == "verified":
            args.append("dev.example.test")
        if baseline is not None:
            args.extend(baseline)
        if use_held_lock:
            args.append("--inherited-lock")
        if inherited_fd is not None:
            args = ["bash", "-c", 'exec 9<&"$1"; shift; exec "$@"',
                    "fixture-fd9", str(inherited_fd), *args]
        result = subprocess.run(args, env=dict(os.environ, IMBC_DEPLOY_ROOT=str(self.root), COMPOSE_PROFILES="file-cutover",
                                              BUILDX_BUILDER="fixture-remote", BUILDKIT_HOST="fixture-remote",
                                              PGBOSS_SCHEMA="fixture_shell_namespace"),
                                capture_output=True, text=True, timeout=15,
                                pass_fds=(inherited_fd,) if inherited_fd is not None else ())
        self.assertEqual(list(self.stage.iterdir()), [], result.stdout + result.stderr)
        return result

    def run_mode(self, mode="verified-preview", digest=None, expected_env="FIXTURE_ONLY\n"):
        result = self.invoke(mode, digest)
        self.assertEqual((self.app / ".env").read_text(), expected_env)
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

    def audit_fixture(self):
        self.stub("flock", f'exec {shutil.which("flock")} "$@"')
        lock = self.root / "run/imbc-deploy.lock"
        lock.touch(mode=0o600)
        for directory in (self.repo, self.app):
            target = directory / "previous directory/old file.txt"
            target.parent.mkdir()
            target.write_bytes(b"tracked\n")
            target.chmod(0o644)
        self.git("add", "--", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "previous fixture")
        old = self.git("rev-parse", "HEAD").decode().strip()
        marker = self.app / ".deployed-source-commit"
        marker.write_text(old + "\n")
        data = self.git("ls-tree", "-r", "-t", "-z", "--full-tree", old)
        manifest = self.gates / f"{old}.tree-paths"
        manifest.write_bytes(data)
        manifest.chmod(0o600)
        return lock, old, hashlib.sha256(data).hexdigest()

    @unittest.skipUnless(GNU_RSYNC and shutil.which("flock"), "requires GNU rsync and flock")
    def test_verified_audit_classifies_real_dry_run_in_private_and_preserves_server(self):
        _, old, digest = self.audit_fixture()
        protected = self.app / "private mixed directory"
        protected.mkdir()
        (protected / ".env.local").write_text("fixture-only\n")
        (protected / "ordinary stale file").write_text("fixture-only\n")
        result = self.invoke("verified-audit", baseline=(old, digest))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(f"IMBC_AUDIT_RESULT=ok revision={self.revision}", result.stdout)
        self.assertNotIn("previous directory", result.stdout + result.stderr)
        self.assertNotIn("old-file", result.stdout + result.stderr)
        self.assertNotIn("private mixed directory", result.stdout + result.stderr)
        public, = [json.loads(line) for line in result.stdout.splitlines() if line.startswith("{")]
        self.assertFalse(public["approved"])
        self.assertEqual(sum(public["counts"].values()), 4)
        report_path = self.gates / public["report"]
        self.assertEqual(report_path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(hashlib.sha256(report_path.read_bytes()).hexdigest(), public["report_sha256"])
        report = json.loads(report_path.read_bytes())
        self.assertEqual({e["path"]: e["classification"] for e in report["deletions"]}, {
            "old-file": "unresolved_untracked",
            "previous directory": "tracked_directory",
            "previous directory/old file.txt": "tracked_file_unchanged",
            "private mixed directory/ordinary stale file": "unresolved_untracked",
        })
        self.assertEqual((protected / ".env.local").read_text(), "fixture-only\n")
        self.assertTrue((self.app / "previous directory/old file.txt").exists())
        self.assertEqual((self.app / ".env").read_text(), "FIXTURE_ONLY\n")
        self.assertFalse((self.app / "new-file").exists())
        self.assertFalse((self.root / "docker").exists())
        self.assertFalse((self.root / "unexpected-curl").exists())

    @unittest.skipUnless(GNU_RSYNC and shutil.which("flock"), "requires GNU rsync and flock")
    def test_verified_audit_refuses_competing_deploy_and_wrong_baseline_digest(self):
        lock, old, digest = self.audit_fixture()
        with lock.open("rb") as descriptor:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            result = self.invoke("verified-audit", baseline=(old, digest))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("IMBC_AUDIT_RESULT=failed step=audit-lock", result.stdout)
        result = self.invoke("verified-audit", baseline=(old, "0" * 64))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("IMBC_AUDIT_RESULT=failed step=preview", result.stdout)
        self.assertNotIn("previous directory", result.stdout + result.stderr)
        self.assertEqual(list(self.gates.glob("deletion-audit-*")), [])

    @unittest.skipUnless(GNU_RSYNC and shutil.which("flock") and sys.platform.startswith("linux"),
                         "requires GNU rsync and Linux fdinfo flock")
    def test_locked_operator_can_audit_without_releasing_or_forwarding_its_lock(self):
        lock, old, digest = self.audit_fixture()
        # Even a caller's second descriptor for the same lock cannot reach rsync.
        (self.root / "bin/rsync").unlink()
        self.stub("rsync", 'for inherited in /proc/$$/fd/*; do\n'
                 '  [[ ! "$inherited" -ef "$IMBC_DEPLOY_ROOT/run/imbc-deploy.lock" ]] || exit 23\n'
                 f'done\nexec {shutil.which("rsync")} "$@"')
        other = self.root / "run/unrelated.lock"
        other.touch(mode=0o600)
        with lock.open("rb") as owned, lock.open("rb") as independent, other.open("rb") as unrelated:
            for mode, candidate in (("missing", None), ("open only", owned.fileno()),
                                    ("different lock file", unrelated.fileno())):
                with self.subTest(mode=mode):
                    result = self.invoke("verified-audit", baseline=(old, digest), use_held_lock=True,
                                         inherited_fd=candidate)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("IMBC_AUDIT_RESULT=failed step=audit-lock", result.stdout)
            fcntl.flock(owned, fcntl.LOCK_SH | fcntl.LOCK_NB)
            result = self.invoke("verified-audit", baseline=(old, digest), use_held_lock=True,
                                 inherited_fd=owned.fileno())
            self.assertNotEqual(result.returncode, 0)
            fcntl.flock(owned, fcntl.LOCK_EX | fcntl.LOCK_NB)
            result = self.invoke("verified-audit", baseline=(old, digest), use_held_lock=True,
                                 inherited_fd=independent.fileno())
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(list(self.gates.glob("deletion-audit-*")), [])
            result = self.invoke("verified-audit", baseline=(old, digest), use_held_lock=True,
                                 inherited_fd=owned.fileno())
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn(f"IMBC_AUDIT_RESULT=ok revision={self.revision}", result.stdout)
            self.assertEqual(len(list(self.gates.glob("deletion-audit-*"))), 1)
            with self.assertRaises(BlockingIOError):
                fcntl.flock(independent, fcntl.LOCK_EX | fcntl.LOCK_NB)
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
        (self.app / ".env").write_text(SERVER_ENV)
        result = self.run_mode("verified", expected_env=SERVER_ENV)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("synthetic guarded refusal", result.stdout)
        self.assertIn("IMBC_DEPLOY_RESULT=failed step=file-cutover-check", result.stdout)
        self.assertEqual((self.root / "docker").read_text(), "--host=unix:///run/docker.sock compose version\n"
                         "--host=unix:///run/docker.sock buildx inspect default\n")

    def test_server_env_cannot_enable_maintenance_profile(self):
        self.accept_guard()
        env = SERVER_ENV + "  export COMPOSE_PROFILES =file-cutover\n"
        (self.app / ".env").write_text(env)
        result = self.run_mode("verified", expected_env=env)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("failed step=env", result.stdout)
        self.assertNotIn("export COMPOSE_PROFILES", result.stdout)
        self.assertNotIn(" --project-name ", (self.root / "docker").read_text())

    def test_verified_build_uses_protected_source_and_up_uses_serving_binds(self):
        self.accept_guard()
        (self.app / ".env").write_text(SERVER_ENV)
        self.stub("curl", '[[ "$*" == *"/api/health/ready" ]]')
        result = self.invoke("verified")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        calls = (self.root / "docker").read_text().splitlines()
        build = next(x for x in calls if x.endswith(" build --builder default"))
        up = next(x for x in calls if " up -d --no-build --pull never " in x)
        self.assertLess(calls.index(build), calls.index(up))
        self.assertRegex(build, r"--project-directory \S+/imbc-release-source/\.stage\.[^/ ]+/src ")
        self.assertIn(f"--project-directory {self.app} ", up)
        for call in (build, up):
            self.assertRegex(call, r"--env-file \S+/server\.env -f \S+/src/compose\.yaml -f \S+/src/compose\.azure\.yaml ")
        self.assertEqual((self.app / ".deployed-revision").read_text(), self.revision + "\n")
        self.assertEqual((self.app / ".env").read_text(), SERVER_ENV)
        self.assertFalse((self.app / "old-file").exists())


if __name__ == "__main__":
    unittest.main()
