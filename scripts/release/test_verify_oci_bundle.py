"""Synthetic local Git trees and OCI tar/layout fixtures; no container or registry needed."""

import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

VERIFY = Path(__file__).with_name("verify-oci-bundle.py").resolve()
TYPE = "application/vnd.oci.image."
EXECUTABLE = {"sbin/tini", "usr/bin/docker", "app/renderer-with-lock.sh"}


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def compact(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":")).encode()


def tar_content(files, modes=None, global_pax=None, rewrite=None):
    content = io.BytesIO()
    with tarfile.open(fileobj=content, mode="w", format=tarfile.PAX_FORMAT, pax_headers=global_pax) as tar:
        for filename, data in files.items():
            member = tarfile.TarInfo(filename)
            directory = isinstance(data, tuple) and data[0] == tarfile.DIRTYPE
            access = (modes or {}).get(filename, 0o755 if directory or filename in EXECUTABLE else 0o644)
            if isinstance(access, tuple):
                member.mode, member.uid, member.gid = access[:3]
                if len(access) == 4:
                    member.pax_headers = access[3]
            else:
                member.mode = access
            if isinstance(data, tuple):
                member.type, member.linkname = data
                tar.addfile(member)
            else:
                member.size = len(data)
                tar.addfile(member, io.BytesIO(data))
    data = content.getvalue()
    return rewrite(data) if rewrite else data


def rewrite_first_header(data, offset, field):
    header = bytearray(data[:512])
    header[offset:offset + len(field)] = field
    header[148:156] = b" " * 8
    header[148:156] = f"{sum(header):06o}".encode("ascii") + b"\0 "
    return bytes(header) + data[512:]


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
        names = {32: "file_cutover_prepare", 33: "file_cutover_final", 43: "file_publication_pending",
                 44: "forecast_foundation", 60: "forecast_imbc_staff_read"}
        for i in range(61):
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
            "etc/passwd": b"root:x:0:0:root:/root:/bin/sh\nnode:x:1000:1000::/home/node:/bin/sh\n",
            "sbin/tini": b"fixture init",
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

    def image(self, role, layers, *, config=None, platform=None, kind="layout", removed_blob=None,
              archive_tail=b"", runtime_overrides=None, label_overrides=None, modes=None, global_pax=None, rewrite=None):
        scope = {"os": "linux", "architecture": "amd64"}
        config = config or {}
        layout = {"oci-layout": compact({"imageLayoutVersion": "1.0.0"})}
        def store(data, suffix):
            checksum = digest(data)
            layout["blobs/sha256/" + checksum[7:]] = data
            return {"mediaType": TYPE + suffix, "digest": checksum, "size": len(data)}

        layer_specs, diff_ids = [], []
        for i, files in enumerate(layers):
            unpacked = tar_content(files, modes, global_pax, rewrite)
            diff_ids.append(digest(unpacked))
            if i == 0:
                layer_specs.append(store(gzip.compress(unpacked, mtime=0), "layer.v1.tar+gzip"))
            else:
                layer_specs.append(store(unpacked, "layer.v1.tar"))
        runtime = {"Labels": {"org.opencontainers.image.revision": self.source, "fixture": "fixture-only-not-receipt"}}
        if role == "api":
            runtime.update({"User": "node", "WorkingDir": "/app", "Entrypoint": ["/sbin/tini", "--"], "Cmd": ["node", "dist/main.js"]})
        if role == "file-cutover":
            runtime.update({"User": "root", "WorkingDir": "/app",
                            "Entrypoint": ["/sbin/tini", "--", "node", "dist/tools/file-cutover.js"]})
            runtime["Labels"]["org.opencontainers.image.base.digest"] = self.pins["roles"]["api"]["digest"]
        if role == "renderer":
            runtime.update({"User": "1000:1000", "Entrypoint": ["node", "/app/renderer.mjs"]})
        runtime["Labels"].update(label_overrides or {})
        runtime.update(runtime_overrides or {})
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

    def write_bundle(self, renderer=True):
        self.image("api", [self.main])
        self.image("web", [{"usr/share/nginx/html/index.html": b"<!doctype html>"}], kind="tar")
        self.image("identity", [{"opt/keycloak/providers/imbc-theme.jar": b"synthetic jar entry"}])
        self.image("file-cutover", [self.main, {"usr/bin/docker": b"synthetic cli"}])
        if renderer:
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
        self.assertEqual(record["migrations"][-1]["tag"], "0060_forecast_imbc_staff_read")
        self.assertEqual(len(record["migrations"]), 61)
        self.assertNotIn("fixture", result.stdout)
        self.assertNotIn(str(self.root), result.stdout)
        (self.repo / "apps/api/drizzle/0044_forecast_foundation.sql").write_bytes(b"unreviewed edit")
        self.assertEqual(self.call().stdout, result.stdout)

    def test_refuses_missing_role_and_release_downgrade(self):
        renderer = self.pins["roles"].pop("renderer")
        self.refusal("role-inventory")
        shutil.rmtree(self.artifacts / renderer["artifact"])
        self.pins["release"] = 1
        self.refusal("release-journal-mismatch")

    def test_release_one_accepts_0043_without_renderer(self):
        renderer = self.pins["roles"].pop("renderer")
        shutil.rmtree(self.artifacts / renderer["artifact"])
        self.pins["release"] = 1
        self.select_journal_prefix(44)
        self.write_bundle(renderer=False)
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)
        receipt = json.loads(result.stdout)
        self.assertEqual(receipt["release"], 1)
        self.assertEqual(receipt["migrations"][-1]["tag"], "0043_file_publication_pending")
        self.assertNotIn("renderer", receipt["roles"])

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
        self.image("api", [self.main, {"app/drizzle/0060_forecast_imbc_staff_read.sql": b"other sql"}])
        self.refusal("image-migration-chain-mismatch")
        journal = json.loads(self.sql["app/drizzle/meta/_journal.json"])
        journal["entries"].reverse()
        self.image("api", [self.main, {"app/drizzle/meta/_journal.json": compact(journal)}])
        self.refusal("image-migration-chain-mismatch")
        self.image("api", [self.main, {"app/drizzle/.wh.0060_forecast_imbc_staff_read.sql": b""}])
        self.refusal("image-migration-chain-mismatch")

    def test_refuses_cutover_built_from_other_api_even_with_same_sql(self):
        self.image("file-cutover", [{**self.main, "app/dist/worker.js": b"different"},
                                    {"usr/bin/docker": b"synthetic cli"}])
        self.refusal("cutover-api-base-mismatch")

    def select_journal_prefix(self, length):
        location = self.repo / "apps/api/drizzle"
        journal_path = location / "meta/_journal.json"
        journal = json.loads(journal_path.read_bytes())
        for removed in journal["entries"][length:]:
            filename = removed["tag"] + ".sql"
            (location / filename).unlink()
            self.main.pop("app/drizzle/" + filename)
        del journal["entries"][length:]
        self.main["app/drizzle/meta/_journal.json"] = compact(journal)
        journal_path.write_bytes(compact(journal))
        self.git("add", "-A")
        self.git("commit", "-qm", "synthetic source chain prefix")
        self.source = self.pins["sourceSha"] = self.git("rev-parse", "HEAD")

    def test_requires_exact_source_journal_tip(self):
        self.select_journal_prefix(60)
        self.refusal("release-journal-mismatch")

    def test_artifact_root_rejects_dotenv_and_receipt(self):
        for filename in (".env", "receipt.json"):
            extra = self.artifacts / filename
            extra.write_bytes(b"fixture-secret")
            self.refusal("artifact-root-inventory")
            extra.unlink()

    def test_api_requires_tini_reconciliation_and_entrypoint(self):
        for missing in ("sbin/tini", "app/dist/tools/reconcile-file-publications.js"):
            self.image("api", [{k: v for k, v in self.main.items() if k != missing}])
            self.refusal("image-content-mismatch")
        self.image("api", [self.main], modes={"sbin/tini": 0o700})
        self.refusal("image-content-mismatch")
        self.image("api", [self.main], runtime_overrides={"Entrypoint": ["/bin/true"]})
        self.refusal("invalid-api-config")

    def test_cutover_requires_executable_cli_root_and_api_manifest_claim(self):
        cli = {"usr/bin/docker": b"synthetic cli"}
        self.image("file-cutover", [self.main, {"usr/bin/unrelated": b"not the docker cli"}])
        self.refusal("image-content-mismatch")
        self.image("file-cutover", [self.main, cli], modes={"usr/bin/docker": 0o644})
        self.refusal("image-content-mismatch")
        self.image("file-cutover", [self.main, cli], runtime_overrides={"User": "node"})
        self.refusal("invalid-cutover-config")
        self.image("file-cutover", [self.main, cli],
                   label_overrides={"org.opencontainers.image.base.digest": "sha256:" + "f" * 64})
        self.refusal("cutover-base-digest-label-mismatch")

    def test_renderer_wrapper_requires_executable_mode(self):
        for mode in (0o644, 0o700, 0o711):
            self.image("renderer", [{"app/renderer.mjs": b"renderer", "app/renderer-with-lock.sh": b"lock"}],
                       modes={"app/renderer-with-lock.sh": mode})
            self.refusal("image-content-mismatch")

    def test_renderer_preserves_effective_directory_access_across_layers(self):
        assets = {"app/renderer.mjs": b"renderer", "app/renderer-with-lock.sh": b"lock"}
        directory = {"app/": (tarfile.DIRTYPE, "")}
        self.image("renderer", [assets, directory], modes={"app/": 0o700})
        self.refusal("image-content-mismatch")
        self.image("renderer", [{"./": (tarfile.DIRTYPE, ""), **assets}], modes={"./": 0o700})
        self.refusal("image-content-mismatch")
        self.image("renderer", [assets, directory], modes={"app/": (0o755, 0, 0, {"SCHILY.acl.access": "fixture"})})
        self.refusal("unsupported-proof-acl")
        # PAX applies effective gid 1000; group search alone is enough on /app.
        self.image("renderer", [assets, directory], modes={"app/": (0o710, 0, 0, {"gid": "1000"})})
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_unknown_supplementary_group_requires_group_and_other_access(self):
        wrapper = "app/renderer-with-lock.sh"
        files = {"app/": (tarfile.DIRTYPE, ""), "app/renderer.mjs": b"renderer", wrapper: b"lock"}
        for path, mode in (("app/", 0o701), (wrapper, 0o705)):
            with self.subTest(path=path):
                self.image("renderer", [files], modes={path: (mode, 0, 50)})
                self.refusal("image-content-mismatch")
        self.image("renderer", [files], modes={"app/": (0o711, 0, 50), wrapper: (0o755, 0, 50)})
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_refuses_global_pax_and_invalid_local_ownership_before_coercion(self):
        wrapper = "app/renderer-with-lock.sh"
        files = {"app/renderer.mjs": b"renderer", wrapper: b"lock"}
        self.image("renderer", [files], global_pax={"gid": "1000"})
        self.refusal("unsupported-global-pax")
        for key, value in (("uid", "not-a-number"), ("gid", "4294967295"), ("uid", "-1")):
            with self.subTest(key=key, value=value):
                self.image("renderer", [files], modes={wrapper: (0o755, 0, 0, {key: value})})
                self.refusal("invalid-layer-access")
        self.image("renderer", [files], modes={wrapper: (0o050, 0, 0, {"gid": "01000"})})
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_raw_layer_header_rejects_numbers_hidden_in_padding_and_accepts_shared_base256(self):
        wrapper = "app/renderer-with-lock.sh"
        files = {wrapper: b"lock", "app/renderer.mjs": b"renderer"}
        # Correct tar checksums and OCI digests: the refusal must come from the raw record parser.
        for field in (b"0\0junkxx", b"\x00001750\0", b"+000000\0"):
            with self.subTest(field=field):
                self.image("renderer", [files], rewrite=lambda data: rewrite_first_header(data, 108, field))
                self.refusal("invalid-tar-numeric")
        self.image("renderer", [files], modes={wrapper: 0o050},
                   rewrite=lambda data: rewrite_first_header(data, 116, b"\x80" + (1000).to_bytes(7, "big")))
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_refuses_solaris_extended_header_and_unparseable_local_pax_size(self):
        wrapper = "app/renderer-with-lock.sh"
        files = {wrapper: b"lock", "app/renderer.mjs": b"renderer"}
        self.image("renderer", [files], modes={wrapper: (0o755, 0, 0, {"gid": "1000"})},
                   rewrite=lambda data: rewrite_first_header(data, 156, b"X"))
        self.refusal("unsupported-pax-format")
        self.image("renderer", [files], modes={wrapper: (0o755, 0, 0, {"size": "not-a-number"})})
        self.refusal("invalid-tar-numeric")

    def test_cutover_root_without_caps_needs_its_own_permission_class(self):
        cli = {"usr/bin/docker": b"synthetic cli"}
        for mode in (0o001, (0o710, 1000, 1000)):
            with self.subTest(mode=mode):
                self.image("file-cutover", [self.main, cli], modes={"usr/bin/docker": mode})
                self.refusal("image-content-mismatch")
        self.image("file-cutover", [self.main, {**cli, "usr/bin/": (tarfile.DIRTYPE, "")}],
                   modes={"usr/bin/": (0o701, 1000, 0)})
        self.refusal("image-content-mismatch")
        self.image("file-cutover", [self.main, cli], modes={"usr/bin/docker": 0o700})
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_api_requires_searchable_command_and_sql_ancestors(self):
        for ancestor in ("app/dist/tools/", "app/drizzle/meta/"):
            with self.subTest(ancestor=ancestor):
                self.image("api", [self.main, {ancestor: (tarfile.DIRTYPE, "")}], modes={ancestor: 0o700})
                self.refusal("image-content-mismatch")

    def test_named_runtime_users_must_resolve_to_the_checked_principal(self):
        self.image("api", [self.main, {"etc/passwd": b"node:x:999:1000::/home/node:/bin/sh\n"}])
        self.refusal("runtime-account-mismatch")
        self.image("api", [self.main])
        self.image("file-cutover", [self.main, {"usr/bin/docker": b"synthetic cli",
                                              "etc/passwd": b"root:x:0:50:root:/root:/bin/sh\n"}])
        self.refusal("runtime-account-mismatch")

    def test_layers_allow_ordinary_links_without_traversing_them(self):
        renderer = {"app/renderer.mjs": b"renderer", "app/renderer-with-lock.sh": b"lock"}
        link = {"scratch": (tarfile.SYMTYPE, "/app")}
        unrelated = {"other/data": b"shared", "other/copy": (tarfile.LNKTYPE, "other/data")}
        self.image("renderer", [{**renderer, **link, **unrelated}])
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)
        # Ancestor not used by the renderer proof: old sparse tracking missed both attacks.
        self.image("renderer", [{**renderer, **link}, {"scratch/renderer.mjs": b"replaced"}])
        self.refusal("non-directory-parent")
        self.image("renderer", [{**renderer, "scratch": b"not a dir"}, {"scratch/.wh.renderer.mjs": b""}])
        self.refusal("non-directory-parent")

    def test_layers_reject_ambiguous_hardlinks(self):
        renderer = {"app/renderer.mjs": b"renderer", "app/renderer-with-lock.sh": b"lock"}
        self.image("renderer", [{**renderer, "data": b"lower layer"}, {"clone": (tarfile.LNKTYPE, "data")}])
        self.refusal("ambiguous-hardlink")
        self.image("renderer", [{**renderer, "link": (tarfile.SYMTYPE, "app/renderer.mjs"),
                                 "clone": (tarfile.LNKTYPE, "link")}])
        self.refusal("ambiguous-hardlink")
        self.image("renderer", [{**renderer, "clone": (tarfile.LNKTYPE, "app/renderer-with-lock.sh")}])
        self.refusal("ambiguous-hardlink")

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
