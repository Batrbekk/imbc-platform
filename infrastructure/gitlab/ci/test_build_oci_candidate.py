#!/usr/bin/env python3
"""Offline build arguments, OCI receipt, and fail-closed tests; no runtime or registry."""

import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest


MODULE = Path(__file__).with_name("build-oci-candidate.py")
SPEC = importlib.util.spec_from_file_location("imbc_oci_candidate", MODULE)
LANE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(LANE)
SOURCE = "a" * 40
CI = {"IMBC_ENABLE_VERIFICATION": "true", "IMBC_ENABLE_OCI_BUILD": "true", "CI_COMMIT_SHA": SOURCE,
      "CI_COMMIT_REF_PROTECTED": "true", "CI_PROJECT_VISIBILITY": "private",
      "CI_PIPELINE_SOURCE": "web", "CI_COMMIT_TAG": "imbc-r2-oci-linux-amd64-qualification", "CI_PROJECT_ID": "302"}
IDENTITY = {"projectId": "302", "platform": "linux/amd64", "sourceSha": SOURCE, "releaseTag": CI["CI_COMMIT_TAG"]}
PLAN = {"version": 1, **IDENTITY,
        "toolchain": {"buildctlPath": "/opt/imbc/buildctl", "buildctlSha256": "d" * 64,
                      "buildkitdPath": "/opt/imbc/buildkitd", "buildkitdSha256": "e" * 64,
                      "buildkitSocket": "/run/user/1000/imbc/buildkit.sock",
                      "buildkitVersion": "v0.35.0", "buildkitRevision": "f" * 40},
        "baseImages": {key: f"{repo}:{tag}@sha256:" + str(i) * 64
                       for i, (key, (repo, tag)) in enumerate(LANE.BASES.items(), 1)}}
PLAN["baseImages"]["rendererWolfi"] = "cgr.dev/chainguard/wolfi-base:latest@" + LANE.RENDERER_CHILD[IDENTITY["platform"]]
FAKE_TOOL = r'''
import csv
import gzip
import hashlib
import json
import os
from pathlib import Path
import sys

mode, expected_path, *args = sys.argv[1:]
assert args[:4] == ["--addr", "unix:///nonexistent/mock", "build", "--frontend"]
assert args[4] == "dockerfile.v0"
assert not {"CI_JOB_TOKEN", "DOCKER_CONFIG", "AWS_SECRET_ACCESS_KEY"} & os.environ.keys()
names = ["--opt", "--local", "--oci-layout", "--output"]
options = {name: [args[i+1] for i, value in enumerate(args) if value == name] for name in names}
opts = dict(item.split("=", 1) for item in options["--opt"])
locals_ = dict(item.split("=", 1) for item in options["--local"])
output = dict(item.split("=", 1) for item in next(csv.reader(options["--output"])))
assert set(output) == {"type", "dest", "tar", "oci-mediatypes", "compression", "force-compression"}
assert output["type"] == "oci" and output["tar"] == "false" and output["oci-mediatypes"] == "true"
assert output["compression"] == "gzip" and output["force-compression"] == "true"
assert not {"--allow", "--secret", "--ssh", "--export-cache", "--import-cache"} & set(args)
expected = json.loads(Path(expected_path).read_text())
assert opts["platform"] == expected["platform"]
revision = "org.opencontainers.image.revision"
base_digest = "org.opencontainers.image.base.digest"
assert opts["label:" + revision] == expected["sourceSha"]
assert opts["build-arg:BUILDKIT_SYNTAX"] == expected["baseImages"]["dockerfile"]
out = Path(output["dest"])
root = Path(locals_["context"])
dockerfile = Path(locals_["dockerfile"]) / opts["filename"]
assert dockerfile.is_file()

kinds = {
  "api": ("api.Dockerfile", {"NODE_IMAGE": "node"}),
  "web": ("web.Dockerfile", {"NODE_IMAGE": "node", "NGINX_IMAGE": "nginx"}),
  "identity": ("Dockerfile", {"IDENTITY_BUILD_IMAGE": "identityNode", "KEYCLOAK_IMAGE": "keycloak",
                            "KEYCLOAK_RUNTIME_IMAGE": "identityRuntime"}),
  "renderer": ("technical-requirements-renderer.Dockerfile", {"RENDERER_BASE_IMAGE": "rendererWolfi"}),
  "file-cutover": ("file-cutover.Dockerfile", {}),
}
kind = out.name
name, build_args = kinds[kind]
assert dockerfile.name == name
assert (root == dockerfile.parent) if kind == "identity" else (root / ".dockerignore").is_file()
for key, image in build_args.items():
    assert opts["build-arg:" + key] == expected["baseImages"][image]
if mode == "builder-with-private-diagnostics" and kind == "identity":
    print("SYNTHETIC prohibited registry credential")
    print("SYNTHETIC prohibited path", file=sys.stderr)
    sys.exit(12)

if kind == "file-cutover":
    assert opts["build-arg:FILE_CUTOVER_BASE_IMAGE"] == "imbc-api-input"
    store, location = options["--oci-layout"][0].split("=", 1)
    assert store == "imbc-api-store"
    api = Path(location)
    assert not (api / "ingest").exists()
    idx = json.loads((api / "index.json").read_text())
    digest = idx["manifests"][0]["digest"]
    assert opts["context:imbc-api-input"] == "oci-layout://imbc-api-store@" + digest
    assert opts["label:" + base_digest] == digest
    previous = json.loads((api / "blobs" / "sha256" / digest[7:]).read_text())["layers"]
else:
    assert not options["--oci-layout"]
    previous = []

files = out / "blobs" / "sha256"
files.mkdir(parents=True)
prefix = "application/vnd.oci.image."
system, arch = expected["platform"].split("/")
def blob(data, kind):
    digest = hashlib.sha256(data).hexdigest()
    (files / digest).write_bytes(data)
    return {"mediaType": prefix + kind, "digest": "sha256:" + digest, "size": len(data)}
def obj(raw, kind):
    return blob(json.dumps(raw).encode(), kind)
for item in previous:
    name = item["digest"][7:]
    (files / name).write_bytes((api / "blobs" / "sha256" / name).read_bytes())
media = "layer.v1.tar+zstd" if kind == "api" and mode == "non-gzip-layer" else "layer.v1.tar+gzip"
layers = previous + [blob(gzip.compress(("synthetic layer " + kind).encode(), mtime=0), media)]
if kind == "file-cutover" and mode == "wrong-api-base":
    (files / previous[0]["digest"][7:]).unlink()
    layers = layers[len(previous):]
if kind == "file-cutover" and mode == "recompressed-api-base":
    old_blob = files / previous[0]["digest"][7:]
    payload = gzip.decompress(old_blob.read_bytes())
    old_blob.unlink()
    layers[0] = blob(gzip.compress(payload, mtime=123), "layer.v1.tar+gzip")
labels = {revision: expected["sourceSha"]}
if mode == "bad-revision" and kind == "web":
    labels[revision] = "d" * 40
if kind == "file-cutover":
    labels[base_digest] = digest
config = obj({"architecture": arch, "os": system, "config": {"Labels": labels}}, "config.v1+json")
manifest = obj({"schemaVersion": 2, "config": config, "layers": layers}, "manifest.v1+json")
manifest["platform"] = {"architecture": arch, "os": system}
(out / "oci-layout").write_text('{"imageLayoutVersion":"1.0.0"}')
index = {"schemaVersion": 2, "manifests": [manifest]}
if mode != "implicit-index-type":
    index["mediaType"] = prefix + ("index" if mode == "incorrect-index-type" and kind == "api" else "index.v1+json")
(out / "index.json").write_text(json.dumps(index))
# BuildKit's containerd output store leaves this root dir after a successful write.
ingest = out / "ingest"
if mode == "ingest-symlink" and kind == "api":
    ingest.symlink_to(out / "blobs", target_is_directory=True)
else:
    ingest.mkdir()
if mode == "residual-ingest" and kind == "api":
    (ingest / "pending").touch()
if mode == "extra-blob" and kind == "api":
    (files / ("f" * 64)).touch()
'''


def approval_bytes(plan):
    raw = json.dumps(plan).encode()
    return raw, hashlib.sha256(raw).hexdigest()


class ApprovalTests(unittest.TestCase):
    def test_protected_approval_gate(self):
        self.assertEqual(LANE.ci_identity(CI), IDENTITY)
        states = {"IMBC_ENABLE_OCI_BUILD": "false", "IMBC_ENABLE_VERIFICATION": "false",
                  "CI_COMMIT_REF_PROTECTED": "false", "CI_PROJECT_VISIBILITY": "public",
                  "CI_PIPELINE_SOURCE": "merge_request_event", "CI_COMMIT_TAG": "main",
                  "CI_DEBUG_TRACE": "true", "CI_COMMIT_SHA": "aabb"}
        for key, value in states.items():
            with self.subTest(key=key), self.assertRaisesRegex(LANE.Refused, "^ci-approval-gate$"):
                LANE.ci_identity({**CI, key: value})

    def test_exact_approval_size_tag_platform_and_digest_pins(self):
        raw, sha = approval_bytes(PLAN)
        self.assertEqual(LANE.parse_approval(raw, sha, IDENTITY), PLAN)
        with self.assertRaisesRegex(LANE.Refused, "^approval-digest-mismatch$"):
            LANE.parse_approval(raw, "0" * 64, IDENTITY)
        for altered in ({"platform": "linux/arm64"}, {"sourceSha": "c" * 40}, {"projectId": "909"},
                        {"releaseTag": "imbc-r2-oci-linux-amd64-other"}):
            with self.subTest(altered=altered), self.assertRaisesRegex(LANE.Refused, "^approval-does-not-match-ci$"):
                values = approval_bytes({**PLAN, **altered})
                LANE.parse_approval(*values, IDENTITY)
        for base in ("docker.io/library/node:26-alpine", "evil.invalid/library/node:26-alpine@sha256:" + "0" * 64):
            plan = copy.deepcopy(PLAN)
            plan["baseImages"]["node"] = base
            with self.subTest(base=base), self.assertRaisesRegex(LANE.Refused, "^base-image-not-pinned$"):
                LANE.parse_approval(*approval_bytes(plan), IDENTITY)

    def test_renderer_requires_digest_from_wolfi_and_rejects_old_approval(self):
        for value in ("cgr.dev/chainguard/wolfi-base:latest",
                      "docker.io/library/alpine:3.24@sha256:" + "1" * 64):
            plan = copy.deepcopy(PLAN)
            plan["baseImages"]["rendererWolfi"] = value
            with self.subTest(value=value), self.assertRaisesRegex(LANE.Refused, "^base-image-not-pinned$"):
                LANE.parse_approval(*approval_bytes(plan), IDENTITY)
        root = MODULE.parents[3]
        dockerfile = (root / "infrastructure/docker/technical-requirements-renderer.Dockerfile").read_text()
        default, = (line.split("=", 1)[1] for line in dockerfile.splitlines() if line.startswith("ARG RENDERER_BASE_IMAGE="))
        plan = copy.deepcopy(PLAN)
        plan["baseImages"]["rendererWolfi"] = default
        self.assertEqual(LANE.parse_approval(*approval_bytes(plan), IDENTITY), plan)
        self.assertTrue(default.endswith("@" + LANE.RENDERER_INDEX))
        for wrong in (LANE.RENDERER_CHILD["linux/arm64"], "sha256:" + "1" * 64):
            plan["baseImages"]["rendererWolfi"] = default.split("@")[0] + "@" + wrong
            with self.subTest(wrong=wrong), self.assertRaisesRegex(LANE.Refused, "^renderer-base-mismatch$"):
                LANE.parse_approval(*approval_bytes(plan), IDENTITY)
        old = copy.deepcopy(PLAN)
        old["baseImages"]["rendererAlpine"] = old["baseImages"].pop("rendererWolfi")
        with self.assertRaisesRegex(LANE.Refused, "^approval-base-inventory$"):
            LANE.parse_approval(*approval_bytes(old), IDENTITY)

    def test_cli_suppresses_input_in_protected_ref_failure(self):
        result = subprocess.run([sys.executable, "-I", str(MODULE)], env={**CI, "CI_COMMIT_TAG": "INTERNAL_PRIVATE"},
                                capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, b"")
        self.assertEqual(result.stderr, b"IMBC_OCI_BUILD=refused reason=ci-approval-gate\n")


class GitOnlyTests(unittest.TestCase):
    def git(self, repo, *args):
        return subprocess.run(["/usr/bin/git", "-C", str(repo), "-c", "user.name=Fixture",
                               "-c", "user.email=fixture@example.local", "-c", "core.hooksPath=/dev/null",
                               *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              check=True, timeout=10).stdout

    def test_committed_bytes_only_no_untracked_or_modified_source(self):
        with tempfile.TemporaryDirectory() as root:
            t = Path(root)
            repo = t / "source"
            repo.mkdir()
            self.git(repo, "init")
            source = repo / "tracked"
            source.write_bytes(b"committed bytes\n")
            self.git(repo, "add", "tracked")
            self.git(repo, "commit", "-m", "fixture")
            sha = self.git(repo, "rev-parse", "HEAD").decode().strip()
            source.write_bytes(b"working tree mutation")
            (repo / "private").write_bytes(b"untracked fixture")
            count = LANE.materialize_git(repo, sha, t / "stage", LANE.clean_env(t))
            self.assertEqual(count, 1)
            self.assertEqual({p.name for p in (t / "stage").iterdir()}, {"tracked"})
            self.assertEqual((t / "stage" / "tracked").read_bytes(), b"committed bytes\n")

    def test_refuses_tracked_credentials_candidates_and_symlinks(self):
        for file_name in (".env", ".npmrc", "symlink"):
            with self.subTest(file=file_name), tempfile.TemporaryDirectory() as root:
                t = Path(root)
                repo = t / "source"
                repo.mkdir()
                self.git(repo, "init")
                path = repo / file_name
                if file_name == "symlink":
                    path.symlink_to("/synthetic/private/input")
                else:
                    path.write_bytes(b"synthetic excluded file")
                self.git(repo, "add", file_name)
                self.git(repo, "commit", "-m", "fixture")
                sha = self.git(repo, "rev-parse", "HEAD").decode().strip()
                with self.assertRaisesRegex(LANE.Refused, "forbidden-tracked-build-input|nonregular-tracked-source"):
                    LANE.materialize_git(repo, sha, t / "stage", LANE.clean_env(t))


class FakeBuilderTests(unittest.TestCase):
    def execute(self, temp, mode):
        source = temp / "staged"
        source.mkdir()
        for name in (".dockerignore", "infrastructure/docker/api.Dockerfile", "infrastructure/docker/web.Dockerfile",
                     "infrastructure/keycloak/identity/Dockerfile", "infrastructure/docker/file-cutover.Dockerfile",
                     "infrastructure/docker/technical-requirements-renderer.Dockerfile"):
            p = source / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.touch()
        tool = temp / "fake-registered-buildctl.py"
        tool.write_text(FAKE_TOOL)
        home = temp / "home"
        home.mkdir()
        approval = temp / "approval"
        raw, digest = approval_bytes(PLAN)
        approval.write_bytes(raw)
        fake = [sys.executable, str(tool), mode, str(approval), "--addr", "unix:///nonexistent/mock"]
        candidate = temp / "candidate"
        tracked_files = sum(path.is_file() for path in source.rglob("*"))
        LANE.build_images(PLAN, fake, source, temp, candidate, LANE.clean_env(home), digest, tracked_files)
        return candidate

    def test_five_local_archives_hashes_role_aliases_and_derived_cutover(self):
        with tempfile.TemporaryDirectory() as root:
            candidate = self.execute(Path(root), "good")
            receipt = json.loads((candidate / "build-receipt.json").read_bytes())
            self.assertFalse(receipt["registryPublished"] or receipt["deploymentAuthorized"])
            self.assertFalse(receipt["dependencyClosureQualified"])
            self.assertEqual(receipt["trackedFiles"], 6)
            self.assertEqual(receipt["compression"], {"type": "gzip", "force": True})
            self.assertEqual(receipt["roleImages"]["worker"], "api")
            self.assertEqual(receipt["roleImages"]["migrator"], "api")
            self.assertEqual(receipt["fileCutoverBaseDigest"], receipt["images"]["api"]["digest"])
            self.assertEqual(set(receipt["images"]), {"api", "web", "identity", "renderer", "file-cutover"})
            for item in receipt["images"].values():
                path = candidate / "images" / item["artifact"]
                self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), item["sha256"])
                self.assertEqual(path.stat().st_size, item["bytes"])
                with tarfile.open(path) as tar:
                    index = json.load(tar.extractfile("index.json"))
                    self.assertEqual(index["mediaType"], "application/vnd.oci.image.index.v1+json")
                    self.assertEqual(index["manifests"][0]["digest"], item["digest"])
                    self.assertTrue(all(name in {"oci-layout", "index.json"} or name.startswith("blobs/sha256/")
                                        for name in tar.getnames()))

    def test_allows_layout_without_optional_index_media_type(self):
        with tempfile.TemporaryDirectory() as root:
            candidate = self.execute(Path(root), "implicit-index-type")
            self.assertTrue((candidate / "build-receipt.json").is_file())

    def test_refuses_residual_or_symlink_ingest_without_removing_it(self):
        for mode in ("residual-ingest", "ingest-symlink"):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as root:
                t = Path(root)
                with self.assertRaisesRegex(LANE.Refused, "^oci-export-ingest-residue$"):
                    self.execute(t, mode)
                ingest = t / "layouts" / "api" / "ingest"
                if mode == "ingest-symlink":
                    self.assertTrue(ingest.is_symlink())
                    self.assertTrue((ingest.parent / "blobs" / "sha256").is_dir())
                else:
                    self.assertTrue((ingest / "pending").is_file())
                self.assertFalse((t / "candidate" / "build-receipt.json").exists())

    def test_failed_build_never_produces_candidate_receipt(self):
        bad = {"wrong-api-base": "oci-cutover-base", "recompressed-api-base": "oci-cutover-base",
               "non-gzip-layer": "oci-descriptor", "bad-revision": "oci-revision-or-platform",
               "incorrect-index-type": "oci-single-manifest",
               "extra-blob": "oci-blob-inventory", "builder-with-private-diagnostics": "build-identity-failed"}
        for mode, refusal in bad.items():
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as root:
                t = Path(root)
                with self.assertRaisesRegex(LANE.Refused, "^" + refusal + "$"):
                    self.execute(t, mode)
                self.assertFalse((t / "candidate" / "build-receipt.json").exists())


if __name__ == "__main__":
    unittest.main()
