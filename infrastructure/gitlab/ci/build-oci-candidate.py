#!/usr/bin/env python3
"""Build OCI candidates from one approved Git tree on a dedicated BuildKit runner."""

import csv
import hashlib
import hmac
import io
import json
import os
from pathlib import Path, PurePosixPath
import platform as host_platform
import re
import stat
import subprocess
import sys
import tarfile
import tempfile


APPROVAL = Path("/etc/imbc/oci-build-approval.v1.json")
APPROVAL_SHA = APPROVAL.with_suffix(".sha256")
ARTIFACT_DIR = "imbc-oci-candidate"
MIB = 1024**2
MAX_JSON = 4 * MIB
HEX40 = re.compile(r"[a-f0-9]{40}")
HEX64 = re.compile(r"[a-f0-9]{64}")
DIGEST = re.compile(r"sha256:[a-f0-9]{64}")
TAG = re.compile(r"imbc-r2-oci-linux-(amd64|arm64)-[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
SAFE_PATH = re.compile(r"/[A-Za-z0-9._/-]+")
ARCHES = {"linux/amd64": {"x86_64", "amd64"}, "linux/arm64": {"aarch64", "arm64"}}
BASES = {
    "dockerfile": ("docker.io/docker/dockerfile", "1.7"),
    "node": ("docker.io/library/node", "26-alpine"),
    "nginx": ("docker.io/nginxinc/nginx-unprivileged", "1.30.6-alpine"),
    "identityNode": ("docker.io/library/node", "22-bookworm-slim"),
    "keycloak": ("quay.io/keycloak/keycloak", "26.8.2"),
    "identityRuntime": ("docker.io/library/amazoncorretto", "21.0.13-al2023-headless"),
    "rendererWolfi": ("cgr.dev/chainguard/wolfi-base", "latest"),
}
# This ABI-changing renderer prototype is scoped to one official index and its exact children.
RENDERER_INDEX = "sha256:7135c6a5e9f29b2542aaefee63d474973312bfdea95555963aef0e648210e4d2"
RENDERER_CHILD = {
    "linux/amd64": "sha256:51bf938fb65a5feabc82a4a23e214c2b0aae1bd1fd385339dd3b95302cfca15d",
    "linux/arm64": "sha256:8523536a81f67c661587457c559bbdbacc3d813e8549a374c40bb277558fa7e1",
}
LAYOUT_TYPE = "application/vnd.oci.image."
INDEX_TYPE = LAYOUT_TYPE + "index.v1+json"
OCI_COMPRESSION = "gzip"
REVISION = "org.opencontainers.image.revision"
BASE_DIGEST = "org.opencontainers.image.base.digest"


class Refused(Exception):
    """Refusals carry only locally generated short reason codes."""


def check(condition, reason):
    if not condition:
        raise Refused(reason)


def matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def unique_object(pairs):
    value = dict(pairs)
    check(len(value) == len(pairs), "duplicate-json-field")
    return value


def json_object(data):
    try:
        out = json.loads(data, object_pairs_hook=unique_object)
    except (ValueError, RecursionError):
        raise Refused("invalid-json") from None
    check(isinstance(out, dict), "invalid-json-object")
    return out


def fields(value, keys, reason):
    check(isinstance(value, dict) and set(value) == set(keys), reason)


def regular(path):
    return stat.S_ISREG(path.lstat().st_mode)


def directory(path):
    return stat.S_ISDIR(path.lstat().st_mode)


def file_digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def read_small(path):
    check(regular(path) and path.stat().st_size <= MAX_JSON, "invalid-metadata-file")
    with path.open("rb") as file:
        result = file.read(MAX_JSON + 1)
    check(len(result) <= MAX_JSON, "invalid-metadata-file")
    return result


def private_subprocess(argv, *, env, cwd, result=False, timeout=60, error="tool-failed"):
    proc = subprocess.run(argv, env=env, cwd=cwd, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE if result else subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, timeout=timeout, check=False)
    check(proc.returncode == 0, error)
    return proc.stdout if result else None


def clean_env(home):
    return {"PATH": "/usr/bin:/bin", "HOME": str(home), "LANG": "C", "LC_ALL": "C",
            "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
            "GIT_NO_REPLACE_OBJECTS": "1", "GIT_TERMINAL_PROMPT": "0"}


def approved_ref(value, repo, tag):
    prefix = f"{repo}:{tag}@"
    return isinstance(value, str) and value.startswith(prefix) and matches(DIGEST, value[len(prefix):])


def ci_identity(ci):
    valid = (ci.get("IMBC_ENABLE_VERIFICATION") == ci.get("IMBC_ENABLE_OCI_BUILD") == "true"
             and ci.get("CI_PROJECT_VISIBILITY") == "private"
             and ci.get("CI_COMMIT_REF_PROTECTED") == "true"
             and ci.get("CI_PIPELINE_SOURCE") == "web" and ci.get("CI_DEBUG_TRACE", "false") != "true")
    tag = TAG.fullmatch(ci.get("CI_COMMIT_TAG", ""))
    project = ci.get("CI_PROJECT_ID")
    sha = ci.get("CI_COMMIT_SHA")
    check(valid and tag and matches(HEX40, sha) and matches(re.compile(r"[1-9][0-9]{0,19}"), project),
          "ci-approval-gate")
    return {"projectId": project, "sourceSha": sha, "releaseTag": tag[0], "platform": f"linux/{tag[1]}"}


def absolute(value):
    return matches(SAFE_PATH, value) and str(PurePosixPath(value)) == value and ".." not in PurePosixPath(value).parts


def admin_file(path, *, executable=False):
    check(path.is_absolute() and not path.is_symlink(), "untrusted-approval-or-tool")
    for parent in path.parents:
        info = parent.lstat()
        check(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
              "untrusted-approval-or-tool")
    info = path.lstat()
    check(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
          "untrusted-approval-or-tool")
    if executable:
        check(info.st_mode & stat.S_IXOTH and not info.st_mode & (stat.S_ISUID | stat.S_ISGID),
              "untrusted-approval-or-tool")


def parse_approval(raw, expected_sha, identity):
    check(matches(HEX64, expected_sha) and hmac.compare_digest(hashlib.sha256(raw).hexdigest(), expected_sha),
          "approval-digest-mismatch")
    plan = json_object(raw)
    fields(plan, ("version", *identity, "toolchain", "baseImages"), "approval-schema")
    check(type(plan["version"]) is int and plan["version"] == 1, "approval-schema")
    check(all(plan[key] == value for key, value in identity.items()), "approval-does-not-match-ci")
    fields(plan["toolchain"], ("buildctlPath", "buildctlSha256", "buildkitdPath", "buildkitdSha256",
                               "buildkitSocket", "buildkitVersion", "buildkitRevision"), "approval-toolchain")
    tool = plan["toolchain"]
    check(all(absolute(tool[key]) for key in ("buildctlPath", "buildkitdPath", "buildkitSocket"))
          and all(matches(HEX64, tool[key]) for key in ("buildctlSha256", "buildkitdSha256"))
          and matches(re.compile(r"v[0-9]+\.[0-9]+\.[0-9]+"), tool["buildkitVersion"])
          and matches(HEX40, tool["buildkitRevision"]), "approval-toolchain")
    fields(plan["baseImages"], BASES, "approval-base-inventory")
    for name, (repo, tag) in BASES.items():
        check(approved_ref(plan["baseImages"][name], repo, tag), "base-image-not-pinned")
    renderer = plan["baseImages"]["rendererWolfi"].rsplit("@", 1)[1]
    check(renderer in (RENDERER_INDEX, RENDERER_CHILD[identity["platform"]]), "renderer-base-mismatch")
    return plan


def builder(plan):
    tool = plan["toolchain"]
    for client_name in ("buildctl", "buildkitd"):
        client = Path(tool[client_name + "Path"])
        admin_file(client, executable=True)
        check(hmac.compare_digest(file_digest(client), tool[client_name + "Sha256"]), "buildkit-binary-digest-mismatch")
    socket = Path(tool["buildkitSocket"])
    uid = os.geteuid()
    for parent in socket.parents:
        info = parent.lstat()
        check(stat.S_ISDIR(info.st_mode) and info.st_uid in (0, uid) and not info.st_mode & 0o022,
              "buildkit-socket-not-exclusive")
    info = socket.lstat()
    check(stat.S_ISSOCK(info.st_mode) and info.st_uid == uid and not info.st_mode & 0o077,
          "buildkit-socket-not-exclusive")
    return [tool["buildctlPath"], "--addr", "unix://" + str(socket)]


def materialize_git(repo, sha, source, env):
    git = ["/usr/bin/git", "-C", str(repo)]
    head = private_subprocess([*git, "rev-parse", "HEAD"], env=env, cwd=repo, result=True, error="source-head")
    check(head.rstrip(b"\n") == sha.encode("ascii"), "source-head-mismatch")
    listing = private_subprocess([*git, "ls-tree", "-rz", "--full-tree", sha],
                                 env=env, cwd=repo, result=True, error="source-tree")
    check(listing.endswith(b"\0") and len(listing) <= 16 * MIB, "invalid-source-tree")
    records = listing[:-1].split(b"\0")
    source.mkdir(mode=0o700)
    command = [*git, "cat-file", "--batch"]
    with subprocess.Popen(command, cwd=repo, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL) as proc:
        try:
            for record in records:
                info, sep, raw_name = record.partition(b"\t")
                match = re.fullmatch(rb"(100644|100755) blob ([a-f0-9]{40})", info)
                check(sep and match, "nonregular-tracked-source")
                filename = raw_name.decode("utf-8")
                parts = filename.split("/")
                check(not any(part in ("", ".", "..", ".git") or "\\" in part for part in parts),
                      "unsafe-tracked-source-path")
                check(not any(part == ".env" or (part.startswith(".env.") and part != ".env.example")
                              or part in (".npmrc", ".netrc", ".dockercfg", ".dockerconfigjson")
                              for part in parts), "forbidden-tracked-build-input")
                dest = source.joinpath(*parts)
                dest.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
                object_id = match[2]
                proc.stdin.write(object_id + b"\n")
                proc.stdin.flush()
                result = re.fullmatch(rb"([a-f0-9]{40}) blob ([0-9]{1,10})\n", proc.stdout.readline(256))
                check(result and result[1] == object_id and int(result[2]) <= 2**31, "invalid-source-blob")
                remaining = int(result[2])
                with dest.open("xb") as file:
                    while remaining:
                        data = proc.stdout.read(min(MIB, remaining))
                        check(data, "truncated-source-blob")
                        file.write(data)
                        remaining -= len(data)
                dest.chmod(0o755 if match[1] == b"100755" else 0o644)
                check(proc.stdout.read(1) == b"\n", "invalid-source-blob-framing")
            proc.stdin.close()
            check(proc.wait(timeout=30) == 0, "source-blob-reader")
        except BaseException:
            proc.kill()
            raise
    return len(records)


def descriptor(obj, allowed):
    check(isinstance(obj, dict) and obj.get("mediaType") in allowed and matches(DIGEST, obj.get("digest"))
          and type(obj.get("size")) is int and obj["size"] > 0 and "urls" not in obj, "oci-descriptor")
    return obj["digest"], obj["size"]


def platform_matches(obj, target):
    system, arch = target.split("/")
    return (isinstance(obj, dict) and obj.get("os") == system and obj.get("architecture") == arch
            and obj.get("variant", "") in (("", "v8") if arch == "arm64" else ("",)))


def normalize_export_store(path):
    """Remove only the empty containerd scratch directory from our tar=false export."""
    check(directory(path), "oci-layout")
    scratch = path / "ingest"
    try:
        mode = scratch.lstat().st_mode
    except FileNotFoundError:
        return
    check(stat.S_ISDIR(mode), "oci-export-ingest-residue")
    try:
        # rmdir does not traverse a symlink and refuses a nonempty directory.
        scratch.rmdir()
    except OSError:
        raise Refused("oci-export-ingest-residue") from None


def check_layout(path, image, plan, base):
    check(directory(path) and {x.name for x in path.iterdir()} == {"oci-layout", "index.json", "blobs"}, "oci-layout")
    blobs = path / "blobs"
    check(directory(blobs) and {x.name for x in blobs.iterdir()} == {"sha256"} and directory(blobs / "sha256"),
          "oci-blob-directory")
    check(json_object(read_small(path / "oci-layout")) == {"imageLayoutVersion": "1.0.0"}, "oci-layout-version")
    index = json_object(read_small(path / "index.json"))
    manifests = index.get("manifests")
    check(index.get("schemaVersion") == 2 and index.get("mediaType", INDEX_TYPE) == INDEX_TYPE
          and isinstance(manifests, list) and len(manifests) == 1, "oci-single-manifest")
    contents = {}

    def blob(desc, allowed):
        digest, size = descriptor(desc, allowed)
        p = blobs / "sha256" / digest[7:]
        if digest not in contents:
            check(regular(p) and p.stat().st_size == size and hmac.compare_digest(file_digest(p), digest[7:]), "oci-blob")
            contents[digest] = size
        check(contents[digest] == size, "oci-blob-size")
        return digest, p

    manifest_digest, p = blob(manifests[0], (LAYOUT_TYPE + "manifest.v1+json",))
    check(platform_matches(manifests[0].get("platform"), plan["platform"]), "oci-manifest-platform")
    manifest = json_object(read_small(p))
    check(manifest.get("schemaVersion") == 2 and isinstance(manifest.get("layers"), list)
          and bool(manifest["layers"]), "oci-manifest")
    _, config_path = blob(manifest.get("config"), (LAYOUT_TYPE + "config.v1+json",))
    config = json_object(read_small(config_path))
    execution_config = config.get("config")
    labels = execution_config.get("Labels") if isinstance(execution_config, dict) else None
    check(platform_matches(config, plan["platform"]) and isinstance(labels, dict)
          and labels.get(REVISION) == plan["sourceSha"], "oci-revision-or-platform")
    layers = [blob(item, (LAYOUT_TYPE + "layer.v1.tar+" + OCI_COMPRESSION,))[0] for item in manifest["layers"]]
    check({p.name for p in (blobs / "sha256").iterdir()} == {key[7:] for key in contents}, "oci-blob-inventory")
    if image == "file-cutover":
        check(labels.get(BASE_DIGEST) == base["digest"] and layers[:len(base["layers"])] == base["layers"]
              and len(layers) > len(base["layers"]), "oci-cutover-base")
    return {"digest": manifest_digest, "layers": layers}


def archive_layout(layout, target):
    entries = [layout / "index.json", layout / "oci-layout", *sorted((layout / "blobs" / "sha256").iterdir())]
    with target.open("xb") as output, tarfile.open(fileobj=output, mode="w|", format=tarfile.GNU_FORMAT) as archive:
        for entry in entries:
            check(regular(entry), "oci-archive-member")
            tar = tarfile.TarInfo(entry.relative_to(layout).as_posix())
            tar.size = entry.stat().st_size
            tar.mode = 0o600
            with entry.open("rb") as file:
                archive.addfile(tar, file)
    return {"artifact": target.name, "bytes": target.stat().st_size, "sha256": file_digest(target)}


def output_option(layout):
    line = io.StringIO()
    csv.writer(line, lineterminator="\n").writerow(("type=oci", f"dest={layout}", "tar=false",
                                                 "oci-mediatypes=true", f"compression={OCI_COMPRESSION}",
                                                 "force-compression=true"))
    return line.getvalue().rstrip("\n")


def build_images(plan, client, source, temp, candidate, env, approval_sha, tracked_files):
    bases = plan["baseImages"]
    images = (
        ("api", "infrastructure/docker/api.Dockerfile", "", {"NODE_IMAGE": bases["node"]}),
        ("web", "infrastructure/docker/web.Dockerfile", "", {"NODE_IMAGE": bases["node"], "NGINX_IMAGE": bases["nginx"]}),
        ("identity", "infrastructure/keycloak/identity/Dockerfile", "infrastructure/keycloak/identity",
         {"IDENTITY_BUILD_IMAGE": bases["identityNode"], "KEYCLOAK_IMAGE": bases["keycloak"],
          "KEYCLOAK_RUNTIME_IMAGE": bases["identityRuntime"]}),
        ("renderer", "infrastructure/docker/technical-requirements-renderer.Dockerfile", "",
         {"RENDERER_BASE_IMAGE": bases["rendererWolfi"]}),
        ("file-cutover", "infrastructure/docker/file-cutover.Dockerfile", "", {"FILE_CUTOVER_BASE_IMAGE": "imbc-api-input"}),
    )
    exported = candidate / "images"
    exported.mkdir(mode=0o700, parents=True)
    artifacts = {}
    layout_root = temp / "layouts"
    layout_root.mkdir(mode=0o700)
    base = None
    for image, dockerfile, context, args in images:
        options = ["--opt", "platform=" + plan["platform"], "--opt", f"label:{REVISION}=" + plan["sourceSha"],
                   "--opt", "build-arg:BUILDKIT_SYNTAX=" + bases["dockerfile"]]
        for name, value in args.items():
            options.extend(("--opt", f"build-arg:{name}={value}"))
        if image == "file-cutover":
            options.extend(("--oci-layout", f"imbc-api-store={layout_root / 'api'}",
                            "--opt", f"context:imbc-api-input=oci-layout://imbc-api-store@{base['digest']}",
                            "--opt", f"label:{BASE_DIGEST}={base['digest']}"))
        layout = layout_root / image
        dockerfile_path = source / dockerfile
        check(regular(dockerfile_path) and directory(source / context), "build-input-missing")
        argv = [*client, "build", "--frontend", "dockerfile.v0", "--progress", "plain",
                "--local", f"context={source / context}", "--local", f"dockerfile={dockerfile_path.parent}",
                "--opt", f"filename={dockerfile_path.name}", *options, "--output", output_option(layout)]
        private_subprocess(argv, env=env, cwd=temp, timeout=30 * 60, error=f"build-{image}-failed")
        normalize_export_store(layout)
        parsed = check_layout(layout, image, plan, base)
        if image == "api":
            base = parsed
        artifacts[image] = {"digest": parsed["digest"], **archive_layout(layout, exported / f"{image}.oci.tar")}
    receipt = {
        "version": 1, "kind": "oci-build-candidate", "sourceSha": plan["sourceSha"], "platform": plan["platform"],
        "sourceTag": plan["releaseTag"], "approvalSha256": approval_sha, "baseImages": bases,
        "trackedFiles": tracked_files, "compression": {"type": OCI_COMPRESSION, "force": True},
        "buildctlSha256": plan["toolchain"]["buildctlSha256"], "buildkitdSha256": plan["toolchain"]["buildkitdSha256"],
        "buildkitVersion": plan["toolchain"]["buildkitVersion"], "buildkitRevision": plan["toolchain"]["buildkitRevision"],
        "images": artifacts, "roleImages": {"api": "api", "worker": "api", "migrator": "api", "web": "web",
                                            "identity": "identity", "file-cutover": "file-cutover", "renderer": "renderer"},
        "fileCutoverBaseDigest": base["digest"], "dependencyClosureQualified": False,
        "registryPublished": False, "deploymentAuthorized": False,
    }
    (candidate / "build-receipt.json").write_text(json.dumps(receipt, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def run(ci):
    identity = ci_identity(ci)
    machine = host_platform.machine().lower()
    check(sys.platform == "linux" and os.geteuid() != 0 and machine in ARCHES[identity["platform"]], "native-builder-required")
    repo = Path.cwd().resolve(strict=True)
    check(absolute(str(repo)), "unsupported-checkout-path")
    artifact = repo / ARTIFACT_DIR
    check(not artifact.exists() and not artifact.is_symlink(), "artifact-path-exists")
    admin_file(APPROVAL)
    admin_file(APPROVAL_SHA)
    expected = read_small(APPROVAL_SHA).decode("ascii").rstrip("\n")
    plan = parse_approval(read_small(APPROVAL), expected, identity)
    client = builder(plan)
    with tempfile.TemporaryDirectory(prefix=".imbc-oci-", dir=repo) as path:
        temp = Path(path)
        home = temp / "empty-home"
        home.mkdir(mode=0o700)
        env = clean_env(home)
        reported = private_subprocess(
            [*client, "debug", "info", "--format", "{{.BuildkitVersion.Version}} {{.BuildkitVersion.Revision}}"],
            env=env, cwd=temp, result=True, error="buildkit-info-failed",
        )
        expected_server = f"{plan['toolchain']['buildkitVersion']} {plan['toolchain']['buildkitRevision']}\n".encode("ascii")
        check(hmac.compare_digest(reported, expected_server), "buildkit-server-mismatch")
        source = temp / "source"
        tracked_files = materialize_git(repo, identity["sourceSha"], source, env)
        candidate = temp / "candidate"
        build_images(plan, client, source, temp, candidate, env, expected, tracked_files)
        candidate.rename(artifact)


def main():
    os.umask(0o077)
    try:
        run(os.environ)
    except KeyboardInterrupt:
        print("IMBC_OCI_BUILD=refused reason=interrupted", file=sys.stderr)
        return 130
    except (Refused, OSError, UnicodeError, subprocess.TimeoutExpired, tarfile.TarError) as exc:
        reason = str(exc) if isinstance(exc, Refused) else "local-tool-or-io-failed"
        print(f"IMBC_OCI_BUILD=refused reason={reason}", file=sys.stderr)
        return 1
    print("IMBC_OCI_BUILD=candidate-only")
    return 0


if __name__ == "__main__":
    sys.exit(main())
