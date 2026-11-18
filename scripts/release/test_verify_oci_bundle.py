"""Synthetic local Git trees and OCI tar/layout fixtures; no container or registry needed."""

import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

VERIFY = Path(__file__).with_name("verify-oci-bundle.py").resolve()
TYPE = "application/vnd.oci.image."


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def compact(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":")).encode()


def tar_content(files):
    content = io.BytesIO()
    with tarfile.open(fileobj=content, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for filename, data in files.items():
            member = tarfile.TarInfo(filename)
            member.size = len(data)
            tar.addfile(member, io.BytesIO(data))
    return content.getvalue()


class Verify(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.repo = self.root / "source"
        self.repo.mkdir()
        self.artifacts = self.root / "artifacts"
        self.artifacts.mkdir()
        self.work = self.root / "private-fixture.json"
        self.git("init", "-q")
        drizzle = self.repo / "apps/api/drizzle"
        (drizzle / "meta").mkdir(parents=True)
        records = []
        self.sql = {}
        names = {32: "file_cutover_prepare", 33: "file_cutover_final", 44: "forecast_foundation"}
        for i in range(45):
            tag = f"{i:04d}_{names.get(i, 'synthetic')}"
            data = f"-- synthetic record {i}\n".encode()
            records.append({"idx": i, "tag": tag, "when": 100 + i, "version": "7", "breakpoints": True})
            self.sql["app/drizzle/" + tag + ".sql"] = data
            (drizzle / (tag + ".sql")).write_bytes(data)
        journal = compact({"dialect": "postgresql", "version": "7", "entries": records})
        self.sql["app/drizzle/meta/_journal.json"] = journal
        (drizzle / "meta/_journal.json").write_bytes(journal)
        self.git("add", ".")
        self.git("commit", "-qm", "synthetic OCI scope")
        self.source = self.git("rev-parse", "HEAD")
        self.main = {
            **self.sql,
            "app/dist/main.js": b"beep",
            "app/dist/worker.js": b"boop",
            "app/dist/database/migrate.js": b"migration placeholder",
            "app/dist/tools/file-cutover.js": b"file tool placeholder",
            "app/dist/tools/reconcile-file-publications.js": b"reconcile placeholder",
        }
        self.pins = {"version": 1, "release": 2, "sourceSha": self.source, "platform": "linux/amd64", "roles": {}}
        self.write_bundle()

    def git(self, *args):
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        env.update({"GIT_AUTHOR_DATE": "2026-01-01T00:00:00Z", "GIT_COMMITTER_DATE": "2026-01-01T00:00:00Z"})
        process = subprocess.run(
            ["git", "-C", str(self.repo), "-c", "user.name=Fixture", "-c", "user.email=fixture@example.local",
             "-c", "commit.gpgsign=false", *args], env=env, capture_output=True, check=True,
        )
        return process.stdout.decode().strip()

    def image(self, role, layers, *, config=None, platform=None, kind="layout", removed_blob=None, archive_tail=b""):
        scope = {"os": "linux", "architecture": "amd64"}
        config = config or {}
        layout = {"oci-layout": compact({"imageLayoutVersion": "1.0.0"})}
        def store(data, suffix):
            checksum = digest(data)
            layout["blobs/sha256/" + checksum[7:]] = data
            return {"mediaType": TYPE + suffix, "digest": checksum, "size": len(data)}

        layer_specs, diff_ids = [], []
        for i, files in enumerate(layers):
            unpacked = tar_content(files)
            diff_ids.append(digest(unpacked))
            if i == 0:
                layer_specs.append(store(gzip.compress(unpacked, mtime=0), "layer.v1.tar+gzip"))
            else:
                layer_specs.append(store(unpacked, "layer.v1.tar"))
        runtime = {"Labels": {"org.opencontainers.image.revision": self.source, "fixture": "fixture-only-not-receipt"}}
        if role == "api":
            runtime.update({"WorkingDir": "/app", "Cmd": ["node", "dist/main.js"]})
        if role == "file-cutover":
            runtime.update({"WorkingDir": "/app", "Entrypoint": ["/sbin/tini", "--", "node", "dist/tools/file-cutover.js"]})
        if role == "renderer":
            runtime.update({"Entrypoint": ["node", "/app/renderer.mjs"]})
        cfg = {"rootfs": {"type": "layers", "diff_ids": diff_ids}, "config": runtime, **scope, **config}
        cfg_desc = store(compact(cfg), "config.v1+json")
        manifest = store(compact({"schemaVersion": 2, "config": cfg_desc, "layers": layer_specs}), "manifest.v1+json")
        layout["index.json"] = compact({"schemaVersion": 2, "mediaType": TYPE + "index.v1+json",
                                         "manifests": [{**manifest, "platform": platform or scope}]})
        if removed_blob == "first-layer":
            layout.pop("blobs/sha256/" + layer_specs[0]["digest"][7:])
        name = role + (".tar" if kind == "tar" else ".oci")
        out = self.artifacts / name
        if kind == "tar":
            out.write_bytes(tar_content(layout) + archive_tail)
        else:
            if out.exists():
                for f in (out / "blobs/sha256").iterdir():
                    f.unlink()
            for filename, data in layout.items():
                f = out / filename
                f.parent.mkdir(parents=True, exist_ok=True)
                f.write_bytes(data)
        self.pins["roles"][role] = {"artifact": name, "digest": manifest["digest"]}
        if role == "api":
            for alias in ("worker", "migrator"):
                self.pins["roles"][alias] = self.pins["roles"][role].copy()
        return out, layer_specs

    def write_bundle(self):
        self.image("api", [self.main])
        self.image("web", [{"usr/share/nginx/html/index.html": b"<!doctype html>"}], kind="tar")
        self.image("identity", [{"opt/keycloak/providers/imbc-theme.jar": b"synthetic jar entry"}])
        self.image("file-cutover", [self.main, {"usr/bin/docker": b"synthetic cli"}])
        self.image("renderer", [{"app/renderer.mjs": b"renderer", "app/renderer-with-lock.sh": b"lock"}])

    def call(self, *, platform="linux/amd64", approval=None):
        self.work.write_bytes(compact(self.pins))
        expected = approval or digest(self.work.read_bytes())[7:]
        return subprocess.run(
            [sys.executable, str(VERIFY), "--repo", str(self.repo), "--artifacts", str(self.artifacts),
             "--pins", str(self.work), "--pins-sha256", expected, "--platform", platform],
            capture_output=True, check=False, text=True,
        )

    def refusal(self, reason, **kwargs):
        result = self.call(**kwargs)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, f"OCI_VERIFY_REFUSED {reason}\n")

    def test_receipt_repeats_across_layout_and_tar_and_ignores_worktree_changes(self):
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)
        record = json.loads(result.stdout)
        self.assertEqual(record["sourceSha"], self.source)
        self.assertEqual(record["platform"], "linux/amd64")
        self.assertEqual(record["kind"], "oci-static-integrity")
        self.assertEqual(record["roles"]["api"], record["roles"]["worker"])
        self.assertEqual(record["roles"]["api"], record["roles"]["migrator"])
        self.assertEqual(record["journalSha256"], digest(self.sql["app/drizzle/meta/_journal.json"])[7:])
        self.assertEqual(record["migrations"][-1]["tag"], "0044_forecast_foundation")
        self.assertEqual(len(record["migrations"]), 45)
        self.assertNotIn("fixture", result.stdout)
        self.assertNotIn(str(self.root), result.stdout)
        (self.repo / "apps/api/drizzle/0044_forecast_foundation.sql").write_bytes(b"unreviewed edit")
        self.assertEqual(self.call().stdout, result.stdout)

    def test_refuses_missing_role_and_release_downgrade(self):
        self.pins["roles"].pop("renderer")
        self.refusal("role-inventory")
        self.pins["release"] = 1
        self.refusal("release-journal-mismatch")

    def test_refuses_separate_worker(self):
        self.pins["roles"]["worker"] = self.pins["roles"]["web"]
        self.refusal("shared-api-image-required")

    def test_refuses_wrong_platform_for_config_and_index(self):
        files = {"opt/keycloak/providers/imbc-theme.jar": b"synthetic jar"}
        self.image("identity", [files], config={"architecture": "arm64"})
        self.refusal("platform-mismatch")
        self.image("identity", [files], platform={"os": "linux", "architecture": "arm64"})
        self.refusal("platform-mismatch")

    def test_refuses_approval_and_manifest_digest_mismatch(self):
        self.refusal("approval-digest-mismatch", approval="0" * 64)
        self.pins["roles"]["identity"]["digest"] = "sha256:" + "0" * 64
        self.refusal("approved-manifest-mismatch")

    def test_refuses_corrupt_blob_and_missing_blob(self):
        files = {"opt/keycloak/providers/imbc-theme.jar": b"synthetic jar"}
        path, specs = self.image("identity", [files])
        layer = path / "blobs/sha256" / specs[0]["digest"][7:]
        data = bytearray(layer.read_bytes())
        data[4] ^= 1  # gzip mtime changes stored bytes without changing the decompressed layer.
        layer.write_bytes(data)
        self.refusal("blob-digest-mismatch")
        self.image("identity", [files], removed_blob="first-layer")
        self.refusal("blob-inventory")

    def test_refuses_mismatched_source_label(self):
        self.image("identity", [{"opt/keycloak/providers/imbc-theme.jar": b"synthetic jar"}],
                   config={"config": {"Labels": {"org.opencontainers.image.revision": "0" * 40}}})
        self.refusal("source-label-mismatch")

    def test_refuses_sql_replacement_and_reordered_journal(self):
        self.image("api", [self.main, {"app/drizzle/0044_forecast_foundation.sql": b"other sql"}])
        self.refusal("image-migration-chain-mismatch")
        journal = json.loads(self.sql["app/drizzle/meta/_journal.json"])
        journal["entries"].reverse()
        self.image("api", [self.main, {"app/drizzle/meta/_journal.json": compact(journal)}])
        self.refusal("image-migration-chain-mismatch")
        self.image("api", [self.main, {"app/drizzle/.wh.0044_forecast_foundation.sql": b""}])
        self.refusal("image-migration-chain-mismatch")

    def test_refuses_cutover_built_from_other_api_even_with_same_sql(self):
        self.image("file-cutover", [{**self.main, "app/dist/worker.js": b"different"},
                                    {"usr/bin/docker": b"synthetic cli"}])
        self.refusal("cutover-api-base-mismatch")

    def test_refuses_dotenv_and_a_second_tar_without_reporting_content(self):
        self.image("renderer", [{"app/renderer.mjs": b"renderer", "app/renderer-with-lock.sh": b"lock",
                                 "app/.env.production": b"fixture-secret"}])
        self.refusal("dotenv-member")
        self.write_bundle()
        self.image("web", [{"usr/share/nginx/html/index.html": b"index"}], kind="tar",
                   archive_tail=tar_content({".env": b"fixture-secret"}))
        self.refusal("invalid-tar-tail")


if __name__ == "__main__":
    unittest.main()
