#!/usr/bin/env python3
"""Package a clean release and generate its OpenAPI only after exact native proof."""
import argparse
import gzip
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path


# Sole legacy wrapper emitted before resultSha256 was recorded by the
# isolated runner. This pins both previously verified original files.
LEGACY_NATIVE_PROOF = {
    "18f2d30bf0e2b7c9ea2eefec513d1de44c080360": (
        "d62ba8c9c0f6d9f10a37421c5d015cd47d7d4e11e54a0ca9b1de99196a024177",
        "0f0985918d0b62ab0651135fcb73bed829846b699a8a58ee338d0f16dcb2847e",
    ),
}


class Refusal(Exception):
    pass


def need(condition, label):
    if not condition:
        raise Refusal(label)


def json_bytes(path):
    need(path.is_file() and not path.is_symlink() and path.stat().st_size < 4_000_000, "invalid_input_file")
    return path.read_bytes()


def read_json(path):
    return json.loads(json_bytes(path))


def sha256(path):
    with path.open("rb") as content:
        h = hashlib.sha256()
        for chunk in iter(lambda: content.read(1024 * 1024), b""):
            h.update(chunk)
        return h.hexdigest()


def git(repository, *args):
    return subprocess.check_output(["git", "-C", str(repository), *args], stderr=subprocess.DEVNULL, timeout=45)


def verify_native(repository, revision, wrapper_path):
    wrapper_bytes = json_bytes(wrapper_path)
    wrapper = json.loads(wrapper_bytes)
    need(wrapper.get("source") == revision, "native_source_mismatch")
    zero = ("failed", "pending", "todo", "sourceDrift")
    need(wrapper.get("exitCode") == 0 and wrapper.get("ownerLeft") == 0
         and wrapper.get("timedOut") is False and wrapper.get("preexistingUnchanged") is True
         and wrapper.get("checkoutClean") is True, "native_wrapper_not_clean")
    manifest = json.loads(git(repository, "show", revision + ":apps/api/test/native-suite-manifest.json"))["groups"]
    runner = git(repository, "show", revision + ":scripts/run-api-native.mjs")
    need(wrapper.get("runnerSha256") == hashlib.sha256(runner).hexdigest(), "native_runner_mismatch")
    need(wrapper.get("phases") == list(manifest), "native_full_schedule_missing")
    result_path = Path(wrapper["result"])
    need(result_path.is_absolute() and result_path.name == "RESULT.json"
         and result_path.resolve().parent.parent == wrapper_path.resolve().parent, "native_result_path")
    result_bytes = json_bytes(result_path)
    result = json.loads(result_bytes)
    need(Path(result["runDirectory"]).resolve() == result_path.resolve().parent, "native_result_directory_mismatch")
    pins = (hashlib.sha256(wrapper_bytes).hexdigest(), hashlib.sha256(result_bytes).hexdigest())
    need(wrapper.get("resultSha256") == pins[1] or LEGACY_NATIVE_PROOF.get(revision) == pins,
         "native_result_hash_mismatch")
    need(result["success"] is True and [p["name"] for p in result["phases"]] == list(manifest),
         "native_result_incomplete")
    for record in result["phases"]:
        need(sorted(record["files"]) == sorted(manifest[record["name"]])
             and all(record[key] == 0 for key in ("failed", "pending", "todo"))
             and record["passed"] > 0, "native_phase_mismatch")
    totals = wrapper["totals"]
    passed = sum(p["passed"] for p in result["phases"])
    file_count = sum(len(p["files"]) for p in result["phases"])
    need(all(totals[key] == result[key] == 0 for key in zero)
         and totals["passed"] == result["passed"] == passed
         and totals["testFiles"] == result["testFiles"] == file_count, "native_totals_mismatch")
    phases = [{"name": r["name"], "passed": r["passed"], "files": len(r["files"])} for r in result["phases"]]
    need(phases == wrapper["phaseResults"], "native_wrapper_phase_mismatch")
    return {"totals": totals, "phases": phases, "runnerSha256": wrapper["runnerSha256"],
            "inputReceiptsSha256": {"wrapper": pins[0], "result": pins[1]}}


def tracked_blobs(repository, revision):
    entries = {}
    for row in git(repository, "ls-tree", "-rz", "--full-tree", revision).rstrip(b"\x00").split(b"\x00"):
        description, name = row.split(b"\t", 1)
        mode, kind, oid = description.decode("ascii").split()
        path = name.decode("utf-8")
        need(kind == "blob" and mode in ("100644", "100755") and path not in entries
             and not path.startswith("/") and ".." not in path.split("/")
             and "\n" not in path and "\r" not in path, "unsupported_source_entry")
        entries[path] = (int(mode, 8) & 0o777, oid)
    return entries


def verify_archive(repository, revision, archive_path, manifest_path):
    expected = tracked_blobs(repository, revision)
    object_format = git(repository, "rev-parse", "--show-object-format").decode().strip()
    need(object_format in ("sha1", "sha256"), "unsupported_git_object_format")
    matched = {}
    with tarfile.open(archive_path, "r:gz") as archive:
        need(archive.pax_headers.get("comment") == revision, "archive_commit_mismatch")
        for member in archive:
            if member.isdir():
                continue
            need(member.isfile() and member.name.startswith("imbc/"), "unsupported_archive_entry")
            path = member.name.removeprefix("imbc/")
            need(path in expected and path not in matched, "archive_path_mismatch")
            git_digest = hashlib.new(object_format, f"blob {member.size}\0".encode())
            file_digest = hashlib.sha256()
            with archive.extractfile(member) as content:
                for chunk in iter(lambda: content.read(1024 * 1024), b""):
                    git_digest.update(chunk)
                    file_digest.update(chunk)
            need(expected[path] == (member.mode & 0o777, git_digest.hexdigest()), "archive_content_mismatch")
            matched[path] = file_digest.hexdigest()
    need(expected.keys() == matched.keys(), "archive_inventory_incomplete")
    manifest_path.write_text("".join(f"{matched[path]}  {path}\n" for path in sorted(matched)), encoding="utf-8")
    return len(matched)


def make_package(repository, revision, wrapper, destination):
    need(re.fullmatch(r"[a-f0-9]{40}|[a-f0-9]{64}", revision)
         and git(repository, "rev-parse", "HEAD").decode().strip() == revision
         and not git(repository, "status", "--porcelain"), "checkout_not_exact_clean")
    native = verify_native(repository, revision, wrapper)
    need(destination.is_absolute() and destination.parent.is_dir()
         and not destination.exists() and not destination.is_symlink()
         and not destination.is_relative_to(repository), "destination_not_new_external_directory")
    node = subprocess.check_output(["node", "--version"], text=True, timeout=12).strip()
    need(node.startswith("v" + (repository / ".nvmrc").read_text().strip() + "."), "node_version_mismatch")
    pnpm = subprocess.check_output(["pnpm", "--version"], cwd=repository, text=True, timeout=12).strip()
    need("pnpm@" + pnpm == read_json(repository / "package.json")["packageManager"], "pnpm_version_mismatch")
    staging = Path(tempfile.mkdtemp(prefix=".imbc-handoff-", dir=destination.parent))
    try:
        for package in ("@imbc/contracts", "@imbc/api"):
            subprocess.run(["pnpm", "--filter", package, "build"], cwd=repository, check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=180)
        openapi_path = staging / "openapi.json"
        with openapi_path.open("xb") as out:
            env = {"PATH": os.environ["PATH"], "LC_ALL": "C", "TZ": "UTC"}
            # Workspaces can share pnpm stores outside the checkout. Allow reads;
            # Node 26 still denies network, writes and child processes by default.
            subprocess.run(["node", "--permission", "--allow-fs-read=*",
                            "apps/api/dist/export-openapi.js"], cwd=repository, env=env, check=True,
                           stdout=out, stderr=subprocess.DEVNULL, timeout=45)
        api = read_json(openapi_path)
        need(api["openapi"] == "3.1.0" and bool(api["paths"]), "openapi_invalid")
        source_tar = staging / "source.tar.gz"
        with tempfile.TemporaryFile() as raw:
            subprocess.run(["git", "-c", "tar.umask=0022", "archive", "--format=tar", "--prefix=imbc/", revision],
                           cwd=repository, check=True, stdout=raw, stderr=subprocess.DEVNULL, timeout=75)
            raw.seek(0)
            with source_tar.open("xb") as stream, gzip.GzipFile(filename="", mode="wb", fileobj=stream,
                                                               mtime=0, compresslevel=6) as zipped:
                shutil.copyfileobj(raw, zipped)
        count = verify_archive(repository, revision, source_tar, staging / "source-files.sha256")
        need(git(repository, "rev-parse", "HEAD").decode().strip() == revision
             and not git(repository, "status", "--porcelain"), "checkout_changed_during_packaging")
        receipt = {"source": revision, "sourceFiles": count, "node": node, "pnpm": pnpm,
                   "openapi": {"version": api["openapi"], "paths": len(api["paths"])}, "native": native,
                   "scope": "exact local source, OpenAPI and native test evidence; no deployment or UAT claim"}
        (staging / "provenance.json").write_text(json.dumps(receipt, indent=2) + "\n")
        files = sorted(staging.iterdir())
        (staging / "SHA256SUMS").write_text("".join(f"{sha256(p)}  {p.name}\n" for p in files))
        destination.mkdir(mode=0o700)
        # Move the manifest last so a partial move does not look like a release.
        for p in files + [staging / "SHA256SUMS"]:
            p.rename(destination / p.name)
        print(json.dumps({"source": revision, "files": count, "nativePassed": native["totals"]["passed"],
                          "openapiPaths": len(api["paths"]), "destination": str(destination)}))
    finally:
        shutil.rmtree(staging)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkout", required=True, type=Path)
    parser.add_argument("--source", required=True)
    parser.add_argument("--native-receipt", required=True, type=Path)
    parser.add_argument("--destination", required=True, type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        need(args.destination.is_absolute(), "destination_not_absolute")
        destination = args.destination.parent.resolve(strict=True) / args.destination.name
        make_package(args.checkout.resolve(strict=True), args.source, args.native_receipt, destination)
    except Refusal as e:
        print(f"Release package refused: {e}", file=sys.stderr)
        raise SystemExit(1)
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError, tarfile.TarError):
        print("Release package refused: unavailable or invalid evidence", file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
