"""Offline deletion preview checks using a synthetic Git tree and local files."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parent.parent / "audit-release-deletions.py"
CANDIDATE = "a" * 40
MARKER = ".deployed-source-commit"
OTHER_MARKER = ".deployed-revision"
BODY = b"\x00synthetic-content-never-in-a-report\xff"


class AuditTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="imbc-release-deletions-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.repo = self.root / "old-git"
        self.app = self.root / "app"
        self.audit = self.root / "reports"
        self.baseline = self.root / "old-tree"
        for path in (self.repo, self.app, self.audit):
            path.mkdir(mode=0o700)
        self.git("init", "--object-format=sha1")
        self.tracked("victim")
        self.capture()

    def git(self, *args):
        env = {"PATH": os.environ["PATH"], "HOME": str(self.root), "GIT_CONFIG_NOSYSTEM": "1",
               "GIT_CONFIG_GLOBAL": "/dev/null"}
        return subprocess.run(
            ["git", "-C", str(self.repo), "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture",
             "-c", "user.email=audit-fixture@imbc.local", *args], env=env, check=True, timeout=10,
            capture_output=True,
        ).stdout

    def file(self, root, name, body=BODY, mode=0o644):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
        path.chmod(mode)
        return path

    def tracked(self, name, body=BODY, mode=0o644):
        self.file(self.repo, name, body, mode)
        return self.file(self.app, name, body, mode)

    def capture(self):
        self.git("add", "--all")
        self.git("commit", "-m", "synthetic baseline")
        self.old = self.git("rev-parse", "HEAD").strip().decode("ascii")
        self.tree = self.git("ls-tree", "-r", "-t", "-z", "--full-tree", self.old)
        self.file(self.root, self.baseline.name, self.tree, 0o600)
        self.mark(MARKER)

    def mark(self, name, value=None):
        (self.app / name).write_bytes(self.old.encode("ascii") + b"\n" if value is None else value)

    def cli(self, *args, data=b""):
        return subprocess.run([sys.executable, "-B", "-I", str(SCRIPT), *args],
                              input=data, capture_output=True, timeout=12)

    def compare(self, data, *, sha=None, app=None, baseline=None, dialect="gnu"):
        base = self.baseline if baseline is None else baseline
        expected = hashlib.sha256(self.tree).hexdigest() if sha is None else sha
        return self.cli("compare", str(base), expected, str(app or self.app), str(self.audit), self.old,
                        CANDIDATE, dialect, data=data)

    def test_fixture_tree_cannot_emit_serving_binding(self):
        self.refuse(self.cli("serving-root-identity", str(self.app), self.old))
        identity = self.app.stat()
        self.refuse(self.cli("compare", str(self.baseline), hashlib.sha256(self.tree).hexdigest(),
                             str(self.app), str(self.audit), self.old, CANDIDATE, "gnu",
                             f"{identity.st_dev}:{identity.st_ino}", data=b"*deleting   victim\n"))

    def refuse(self, result):
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(result.stdout, b"")
        self.assertEqual(result.stderr, b"IMBC_RELEASE_DELETION_AUDIT=refused\n")
        self.assertFalse(list(self.audit.iterdir()))

    def report(self, result):
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, b"")
        self.assertEqual(len(result.stdout.splitlines()), 1)
        receipt = json.loads(result.stdout)
        self.assertEqual(set(receipt), {"status", "approved", "counts", "report", "report_sha256"})
        self.assertEqual(receipt["status"], "classified_preview_only")
        self.assertIs(receipt["approved"], False)
        self.assertRegex(receipt["report"], r"^deletion-audit-[a-f0-9]{32}\.json$")
        output = self.audit / receipt["report"]
        self.assertEqual(list(self.audit.iterdir()), [output])
        self.assertEqual(stat.S_IMODE(output.stat().st_mode), 0o600)
        data = output.read_bytes()
        self.assertEqual(hashlib.sha256(data).hexdigest(), receipt["report_sha256"])
        private = json.loads(data)
        self.assertEqual(private["version"], 1)
        self.assertTrue(all(key not in private for key in ("serving_root", "serving_root_device", "serving_root_inode")))
        self.assertEqual(private["old_sha"], self.old)
        self.assertEqual(private["candidate_sha"], CANDIDATE)
        self.assertEqual(private["counts"], receipt["counts"])
        for absent in (BODY[1:-1], str(self.root).encode(), self.old.encode(), CANDIDATE.encode()):
            self.assertNotIn(absent, result.stdout)
        self.assertNotIn(BODY[1:-1], data)
        self.assertIs(private["approved"], False)
        return receipt["counts"], {row["path"]: row["classification"] for row in private["deletions"]}

    def test_exact_blob_executable_directory_unicode_mode_changes_and_unread_extras(self):
        self.tracked(" executable  ", mode=0o755)
        self.tracked("old-dir/Қазақстан  ")
        changed = self.tracked("changed")
        mode = self.tracked("mode")
        replaced = self.tracked("replaced")
        (self.repo / "old-link").symlink_to("victim")
        (self.app / "old-link").symlink_to("victim")
        self.capture()
        changed.write_bytes(b"X" + BODY[1:])
        mode.chmod(0o755)
        replaced.unlink()
        replaced.mkdir()
        extra = self.file(self.app, "untracked")
        with extra.open("r+b") as stream:
            stream.truncate(300 * 1024 * 1024)  # Sparse; above the limit for any inspected tracked file.
        extra.chmod(0)
        (self.app / "outside-link").symlink_to(self.root / "absent")
        os.mkfifo(self.app / "pipe", 0o600)
        all_paths = [
            "victim", " executable  ", "old-dir/Қазақстан  ", "old-dir/", "changed",
            "mode", "replaced/", "untracked", "old-link", "outside-link", "pipe",
        ]
        stream = b">f+++++++++ new-candidate-path\n" + "".join(f"*deleting   {p}\n" for p in all_paths).encode()
        result = self.compare(stream)
        counts, private = self.report(result)
        self.assertEqual(counts, {
            "tracked_file_unchanged": 3, "tracked_directory": 1, "unresolved_modified": 2,
            "unresolved_untracked": 1, "unresolved_symlink": 2, "unresolved_special": 1,
            "unresolved_type_mismatch": 1,
        })
        self.assertEqual(private, {
            "victim": "tracked_file_unchanged", " executable  ": "tracked_file_unchanged",
            "old-dir/Қазақстан  ": "tracked_file_unchanged", "old-dir": "tracked_directory",
            "changed": "unresolved_modified", "mode": "unresolved_modified", "replaced": "unresolved_type_mismatch",
            "untracked": "unresolved_untracked", "old-link": "unresolved_symlink",
            "outside-link": "unresolved_symlink", "pipe": "unresolved_special",
        })
        self.assertNotIn("Қазақстан".encode(), result.stdout)
        self.assertEqual((self.app / "victim").read_bytes(), BODY)
        self.assertTrue((self.app / "outside-link").is_symlink())

    def test_real_local_rsync_dry_run_is_accepted_without_modifying_the_destination(self):
        rsync = shutil.which("rsync")
        if not rsync:
            self.skipTest("local rsync unavailable")
        candidate = self.root / "candidate"
        candidate.mkdir()
        self.file(candidate, "added")
        self.file(self.app, " leading  ")
        self.file(self.app, "old/Ескі")
        self.file(self.app, "keep-private/.env")
        self.file(self.app, "keep-private/node_modules/local")
        self.file(self.app, "keep-private/ordinary")
        output = subprocess.run(
            [rsync, "-n", "-rlp", "--delete", "--checksum", "--8-bit-output", "--out-format=%i %n",
             "--exclude=" + MARKER, "--exclude=" + OTHER_MARKER, "--exclude=.env*", "--exclude=node_modules",
             str(candidate) + "/", str(self.app) + "/"],
            env={**os.environ, "LC_ALL": "C"}, timeout=10, check=True, capture_output=True,
        ).stdout
        version = subprocess.check_output([rsync, "--version"], timeout=10)
        dialect = "gnu" if version.startswith(b"rsync  version ") else "openrsync"
        counts, private = self.report(self.compare(output, dialect=dialect))
        self.assertEqual(counts["tracked_file_unchanged"], 1)
        self.assertEqual(set(private), {"victim", " leading  ", "old", "old/Ескі", "keep-private/ordinary"})
        self.assertNotIn("keep-private/.env", private)
        self.assertEqual((self.app / "old/Ескі").read_bytes(), BODY)
        self.assertFalse((self.app / "added").exists())

    def test_known_nonempty_directory_warning_is_not_a_deletion(self):
        self.file(self.app, "protected/.env")
        self.file(self.app, "protected/drop")
        self.refuse(self.compare(b"cannot delete non-empty directory: ../outside\n"))
        self.refuse(self.compare(b"cannot delete non-empty directory: victim\n"))
        self.refuse(self.compare(b"cannot delete non-empty directory: protected\n*deleting   protected/\n"))
        result = self.compare(b"cannot delete non-empty directory: protected\n*deleting   protected/drop\n")
        self.assertNotIn(b"protected", result.stdout)
        counts, paths = self.report(result)
        self.assertEqual(counts["unresolved_untracked"], 1)
        self.assertEqual(paths, {"protected/drop": "unresolved_untracked"})

    def test_duplicate_traversal_control_escape_and_incomplete_stream_are_refused(self):
        self.file(self.app, "  ../victim")  # A traversing padded GNU name must not become this Apple name.
        for stream in (
            b"*deleting   victim\n*deleting   victim\n",
            b"*deleting   ../victim\n", b"*deleting   /victim\n", b"*deleting   ./victim\n",
            b"*deleting   old//victim\n", b"*deleting   victim/\n", b"*deleting   absent\n",
            b"*deleting   old\\#012victim\n", b"*deleting   victim\r\n", b"*deleting   vic\ttim\n",
            b"*deleting   victim", b"*deleting   victim\nunknown header\n",
            b"*deleting   victim\n>f+++++++++ ../unknown\n", b"*deleting   \xff\n",
        ):
            with self.subTest(stream=stream):
                self.refuse(self.compare(stream))

    def test_version_selects_padding_and_a_missing_gnu_path_never_falls_back_to_apple(self):
        self.file(self.app, "  victim")
        result = self.compare(b"*deleting   victim\n")
        counts, paths = self.report(result)
        self.assertEqual(counts["tracked_file_unchanged"], 1)
        self.assertEqual(paths, {"victim": "tracked_file_unchanged"})
        (self.audit / json.loads(result.stdout)["report"]).unlink()
        (self.app / "victim").unlink()
        self.refuse(self.compare(b"*deleting   victim\n"))
        _, paths = self.report(self.compare(b"*deleting   victim\n", dialect="openrsync"))
        self.assertEqual(paths, {"  victim": "unresolved_untracked"})

    def test_marker_accepts_only_exact_revisions_from_regular_files(self):
        (self.app / MARKER).unlink()
        self.refuse(self.cli("marker", str(self.app), self.old))
        self.mark(OTHER_MARKER, self.old.encode())
        accepted = self.cli("marker", str(self.app), self.old)
        self.assertEqual((accepted.returncode, accepted.stdout, accepted.stderr), (0, b"", b""))
        self.mark(MARKER)
        accepted = self.cli("marker", str(self.app), self.old)
        self.assertEqual((accepted.returncode, accepted.stdout, accepted.stderr), (0, b"", b""))
        for value in (b"b" * 40, self.old.encode() + b"\n\n", self.old.encode() + b"\r\n"):
            self.mark(MARKER, value)
            self.refuse(self.compare(b""))
        (self.app / MARKER).unlink()
        (self.app / MARKER).symlink_to(OTHER_MARKER)
        self.refuse(self.cli("marker", str(self.app), self.old))
        self.refuse(self.compare(b""))

    def test_baseline_pins_private_regular_file_and_framing(self):
        data = b"*deleting   victim\n"
        self.refuse(self.compare(data, sha="f" * 64))
        self.baseline.chmod(0o644)
        self.refuse(self.compare(data))
        self.baseline.chmod(0o600)
        alias = self.root / "linked-baseline"
        alias.symlink_to(self.baseline)
        self.refuse(self.compare(data, baseline=alias))
        for invalid in (self.tree[:-1], self.tree + self.tree, self.tree.replace(b"\tvictim", b"\t../victim")):
            self.baseline.write_bytes(invalid)
            self.refuse(self.compare(data, sha=hashlib.sha256(invalid).hexdigest()))

    def test_no_intermediate_symlinks_and_private_report_directory_required(self):
        target = self.root / "target"
        target.mkdir()
        self.file(target, "victim")
        (self.app / "link").symlink_to(target)
        self.refuse(self.compare(b"*deleting   link/victim\n"))
        alias = self.root / "alias"
        alias.symlink_to(self.app)
        self.refuse(self.compare(b"", app=alias))
        self.audit.chmod(0o755)
        self.refuse(self.compare(b""))


if __name__ == "__main__":
    unittest.main()
