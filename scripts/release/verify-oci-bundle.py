#!/usr/bin/env python3
"""Verify preselected OCI release artifacts offline. The receipt is integrity evidence only."""

import argparse
from contextlib import contextmanager
import gzip
import hashlib
from itertools import chain
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tarfile
import zlib

CHUNK = 1 << 20
MAX_JSON = 4 * CHUNK
MAX_LAYER = 16 * (1 << 30)
MAX_EFFECTIVE_ENTRIES = 750_000
MAX_TAR_ID = 0xffff_fffe
TAR_SIGNED_LIMIT = 1 << 63
HEX = r"[0-9a-f]{64}"
SHA = re.compile(r"(?:[0-9a-f]{40}|[0-9a-f]{64})")
ARTIFACT = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}")
TAG = re.compile(r"[0-9]{4}_[a-z0-9_]+")
BLOB = re.compile(r"blobs/sha256/" + HEX)
DIGEST = re.compile(r"sha256:" + HEX)
PAX_ID = re.compile(r"[0-9]{1,10}")
PAX_SIZE = re.compile(r"[0-9]{1,19}")
PAX_TIME = re.compile(r"(-?[0-9]{1,19})(?:\.[0-9]+)?")
TAR_OCTAL = re.compile(rb"[0-7]*")
MEDIATYPE = "application/vnd.oci.image."
API_PROOFS = (
    "sbin/tini", "app/dist/main.js", "app/dist/worker.js", "app/dist/database/migrate.js",
    "app/dist/tools/file-cutover.js", "app/dist/tools/reconcile-file-publications.js",
)
EXECUTABLE_PROOFS = {"sbin/tini", "usr/bin/docker", "app/renderer-with-lock.sh"}
# Base workload manifests also pin the API and renderer to 1000:1000.
RUNTIME_IDS = {"api": (1000, 1000), "file-cutover": (0, 0), "renderer": (1000, 1000)}
RUNTIME_ACCOUNT = {"api": b"node", "file-cutover": b"root"}
PASSWD = "etc/passwd"
IMPLIED_DIRECTORY = ("dir", None, (0o755, 0, 0))
SCRIPT = {
    "api": API_PROOFS,
    "web": ("usr/share/nginx/html/index.html",),
    "identity": ("opt/keycloak/providers/imbc-theme.jar",),
    "file-cutover": (*API_PROOFS, "usr/bin/docker"),
    "renderer": ("app/renderer.mjs", "app/renderer-with-lock.sh"),
}
ROLES = ("api", "worker", "migrator", "web", "identity", "file-cutover")
# A new reviewed SQL migration requires an explicit change to the release boundary.
RELEASE_JOURNAL_END = {1: "0043_file_publication_pending", 2: "0060_forecast_imbc_staff_read"}
SQLROOT = "app/drizzle/"
JOURNAL = SQLROOT + "meta/_journal.json"


class Refused(Exception):
    def __init__(self, code):
        self.code = code


def check(condition, code):
    if not condition:
        raise Refused(code)


def match(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def hashbytes(data):
    return hashlib.sha256(data).hexdigest()


def parse_json(data):
    def distinct(pairs):
        result = {}
        for key, value in pairs:
            check(key not in result, "duplicate-json-key")
            result[key] = value
        return result

    check(len(data) <= MAX_JSON, "metadata-limit")
    value = json.loads(data.decode("utf-8"), object_pairs_hook=distinct,
                       parse_constant=lambda _: check(False, "invalid-json"))
    check(isinstance(value, dict), "invalid-json-object")
    return value


def git(repo, *args):
    # Do not honor replacement objects or an inherited GIT_DIR, index or object store.
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    # A partial clone with missing promisor objects must fail, not fetch.
    env.update(GIT_NO_LAZY_FETCH="1", GIT_ALLOW_PROTOCOL="", GIT_TERMINAL_PROMPT="0")
    result = subprocess.run(["git", "--no-replace-objects", "-C", str(repo), *args],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, check=False)
    check(result.returncode == 0, "source-not-resolved")
    return result.stdout


def source_chain(repo, source, release):
    check(match(SHA, source) and git(repo, "cat-file", "-t", source) == b"commit\n" and
          git(repo, "rev-parse", "--verify", source).strip() == source.encode("ascii"), "source-not-commit")
    db_path = "apps/api/drizzle/"
    journal = git(repo, "cat-file", "blob", source + ":" + db_path + "meta/_journal.json")
    parsed = parse_json(journal)
    entries = parsed.get("entries")
    check(parsed.get("dialect") == "postgresql" and isinstance(entries, list) and entries, "invalid-journal")
    tip = entries[-1]
    check(isinstance(tip, dict) and tip.get("tag") == RELEASE_JOURNAL_END[release], "release-journal-mismatch")
    files = {JOURNAL: hashbytes(journal)}
    chain = []
    previous = 0
    for index, entry in enumerate(entries):
        check(isinstance(entry, dict), "invalid-journal")
        tag, when = entry.get("tag"), entry.get("when")
        check(type(entry.get("idx")) is int and entry["idx"] == index and
              match(TAG, tag) and tag.startswith(f"{index:04d}_") and
              type(when) is int and when > previous, "invalid-journal-order")
        name = tag + ".sql"
        sql = git(repo, "cat-file", "blob", source + ":" + db_path + name)
        files[SQLROOT + name] = hashbytes(sql)
        chain.append({"tag": tag, "sha256": files[SQLROOT + name]})
        previous = when
    names = git(repo, "ls-tree", "-z", "--name-only", source + ":" + db_path.rstrip("/"))
    check({name.decode("utf-8") for name in names.split(b"\0") if name.endswith(b".sql")} ==
          {line["tag"] + ".sql" for line in chain}, "journal-sql-inventory")
    check({"0032_file_cutover_prepare.sql", "0033_file_cutover_final.sql"}.issubset(
        {line["tag"] + ".sql" for line in chain}), "cutover-journal-missing")
    check(("0044_forecast_foundation.sql" in {line["tag"] + ".sql" for line in chain}) == (release == 2),
          "release-journal-mismatch")
    return files, chain


def archive_name(name):
    while name.startswith("./"):
        name = name[2:]
    check(len(name) <= 4096 and not name.startswith("/") and "\\" not in name, "unsafe-member")
    name = name.rstrip("/")
    if name in ("", "."):
        return ""
    check(all(part not in ("", ".", "..") for part in name.split("/")), "unsafe-member")
    return name


def regular(member):
    return member.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not member.issparse()


def top_file(name):
    return name in ("index.json", "oci-layout") or match(BLOB, name)


def raw_tar_number(field, *, signed=False, binary=True):
    if field[0] & 0x80:
        # The Go OCI reader and Python agree on these GNU base-256 encodings.
        check(binary and field[0] in (0x80, 0xff), "invalid-tar-numeric")
        value = int.from_bytes(field[1:], "big")
        if field[0] == 0xff:
            value -= 1 << (8 * (len(field) - 1))
    else:
        digits = field.lstrip(b" ").rstrip(b" \0")
        # An embedded or leading NUL can make a parser ignore encoded digits.
        check(TAR_OCTAL.fullmatch(digits), "invalid-tar-numeric")
        value = int(digits or b"0", 8)
    check((-TAR_SIGNED_LIMIT if signed else 0) <= value < TAR_SIGNED_LIMIT, "invalid-tar-numeric")
    return value


def validate_raw_header(buf):
    # Let tarfile diagnose short reads and normal all-zero tar terminators.
    if len(buf) != tarfile.BLOCKSIZE or not any(buf):
        return
    kind = buf[156:157]
    check(kind != tarfile.XGLTYPE, "unsupported-global-pax")
    check(kind != tarfile.SOLARIS_XHDTYPE, "unsupported-pax-format")
    for start, end in ((100, 108), (108, 116), (116, 124), (124, 136), (136, 148),
                       (148, 156), (329, 337), (337, 345)):
        value = raw_tar_number(buf[start:end], signed=start == 136, binary=start != 148)
        if start in (108, 116):
            check(value <= MAX_TAR_ID, "invalid-layer-access")


class StrictTarInfo(tarfile.TarInfo):
    @classmethod
    def frombuf(cls, buf, encoding, errors):
        if hasattr(tarfile.TarInfo, "_frombuf"):
            return cls._frombuf(buf, encoding, errors)
        return cls._checked_header(super().frombuf, buf, encoding, errors)

    @classmethod
    def _frombuf(cls, buf, encoding, errors, **options):
        # Current Python uses this from _fromtarfile, bypassing public frombuf.
        return cls._checked_header(super()._frombuf, buf, encoding, errors, **options)

    @staticmethod
    def _checked_header(parse, buf, encoding, errors, **options):
        validate_raw_header(buf)
        try:
            return parse(buf, encoding, errors, **options)
        except tarfile.EOFHeaderError:
            raise
        except tarfile.HeaderError:
            # The default reader treats some damaged later headers as normal EOF.
            raise Refused("invalid-tar-header") from None

    def _proc_pax(self, archive):
        check(self.type == tarfile.XHDTYPE, "unsupported-pax-format")
        return super()._proc_pax(archive)

    def _apply_pax_info(self, headers, encoding, errors):
        # tarfile otherwise turns a malformed uid or gid into zero. Validate the
        # original decimal value before it can be mistaken for privileged ownership.
        for key in ("uid", "gid"):
            if key in headers:
                value = headers[key]
                check(match(PAX_ID, value) and int(value) <= MAX_TAR_ID, "invalid-layer-access")
        if "size" in headers:
            value = headers["size"]
            check(match(PAX_SIZE, value) and int(value) < TAR_SIGNED_LIMIT, "invalid-tar-numeric")
        for key in ("mtime", "atime", "ctime"):
            if key in headers:
                stamp = PAX_TIME.fullmatch(headers[key])
                check(stamp and -TAR_SIGNED_LIMIT <= int(stamp[1]) < TAR_SIGNED_LIMIT, "invalid-tar-numeric")
        super()._apply_pax_info(headers, encoding, errors)


class Layout:
    """Open only exact named members; never extract an archive or follow a layout symlink."""

    def __init__(self, path):
        self.path = path

    @contextmanager
    def open(self):
        self.entries = {}
        file_type = self.path.lstat().st_mode
        if stat.S_ISDIR(file_type):
            check({p.name for p in self.path.iterdir()} == {"index.json", "oci-layout", "blobs"},
                  "layout-inventory")
            blobs = self.path / "blobs"
            check(stat.S_ISDIR(blobs.lstat().st_mode) and {p.name for p in blobs.iterdir()} == {"sha256"},
                  "layout-inventory")
            digest_dir = blobs / "sha256"
            check(stat.S_ISDIR(digest_dir.lstat().st_mode), "layout-inventory")
            for f in chain(digest_dir.iterdir(), (self.path / "index.json", self.path / "oci-layout")):
                name = f.relative_to(self.path).as_posix()
                meta = f.lstat()
                check(top_file(name) and stat.S_ISREG(meta.st_mode) and len(self.entries) < 2_048,
                      "layout-inventory")
                self.entries[name] = (f, meta.st_size)
            self.tar = None
            yield self
        else:
            check(stat.S_ISREG(file_type), "invalid-artifact")
            with tarfile.open(self.path, mode="r:", tarinfo=StrictTarInfo) as self.tar:
                seen = set()
                for member in self.tar:
                    name = archive_name(member.name)
                    check(name not in seen and len(seen) < 2_052, "layout-inventory")
                    seen.add(name)
                    if member.isdir():
                        check(name in ("", ".", "blobs", "blobs/sha256"), "layout-inventory")
                    else:
                        check(top_file(name) and regular(member), "layout-inventory")
                        self.entries[name] = (member, member.size)
                zero_tail(self.tar.fileobj)
                yield self

    @contextmanager
    def member(self, name):
        check(name in self.entries, "missing-blob")
        entry, size = self.entries[name]
        handle = self.tar.extractfile(entry) if self.tar else entry.open("rb")
        with handle:
            yield handle, size

    def data(self, name):
        with self.member(name) as (handle, size):
            check(0 < size <= MAX_JSON, "metadata-limit")
            data = handle.read(size + 1)
            check(len(data) == size, "metadata-size")
            return data


def descriptor(item, mediatypes):
    check(isinstance(item, dict) and item.get("mediaType") in mediatypes and
          match(DIGEST, item.get("digest")) and type(item.get("size")) is int and
          0 < item["size"] <= MAX_LAYER and not any(k in item for k in ("urls", "data")),
          "invalid-descriptor")
    return item["digest"], item["size"], item["mediaType"]


def load_json(layout, digest, size):
    data = layout.data("blobs/sha256/" + digest[7:])
    check(len(data) == size and hashbytes(data) == digest[7:], "blob-digest-mismatch")
    return parse_json(data)


class DigestReader:
    def __init__(self, stream, limit):
        self.stream = stream
        self.limit = limit
        self.size = 0
        self.hash = hashlib.sha256()

    def read(self, size):
        data = self.stream.read(size)
        self.size += len(data)
        check(self.size <= self.limit, "layer-size-limit")
        self.hash.update(data)
        return data


def resolved_platform(value, platform):
    arch = platform.split("/")[1]
    variant = {"amd64": ("", "v1"), "arm64": ("", "v8")}[arch]
    return (isinstance(value, dict) and value.get("os") == "linux" and
            value.get("architecture") == arch and value.get("variant", "") in variant and
            not any(value.get(key) for key in ("os.version", "os.features", "features")))


def parent_names(path):
    parts = path.split("/")
    return ("/".join(parts[:index]) for index in range(1, len(parts)))


def member_names(archive):
    """The root directory can be explicit; no path is written to the host."""
    seen = set()
    for member in archive:
        name = archive_name(member.name)
        check(name or member.isdir(), "unsafe-member")
        check(name not in seen and len(seen) < 500_000, "layer-inventory")
        seen.add(name)
        basename = name.rsplit("/", 1)[-1]
        check(not (basename == ".env" or basename.startswith(".env.")), "dotenv-member")
        yield name, basename, member


def zero_tail(stream):
    tail = 0
    while data := stream.read(CHUNK):
        check(data.count(0) == len(data), "invalid-tar-tail")
        tail += len(data)
    check(tail >= 512 and tail % 512 == 0, "invalid-tar-tail")


def scan_layer(raw, layer, diff_id, watched):
    digest, size, media = layer
    saved = DigestReader(raw, size)
    if media.endswith("+gzip"):
        with gzip.GzipFile(filename="", fileobj=saved) as decoded:
            changes = layer_changes(decoded, diff_id, watched)
    else:
        changes = layer_changes(saved, diff_id, watched)
    check(saved.size == size and saved.hash.hexdigest() == digest[7:], "blob-digest-mismatch")
    return changes


def access_metadata(member):
    check(member.mode >= 0 and 0 <= member.uid <= MAX_TAR_ID and 0 <= member.gid <= MAX_TAR_ID,
          "invalid-layer-access")
    return member.mode & 0o777, member.uid, member.gid


def permitted(access, principal, bits):
    mode, owner, group = access
    uid, gid = principal
    # Owner and primary group decide directly. Otherwise a runtime supplementary
    # group could select the group class even when "other" would have allowed it.
    # Root under cap_drop: ALL does not bypass the selected permissions.
    mask = bits << 6 if owner == uid else bits << 3 if group == gid else (bits << 3) | bits
    return mode & mask == mask


def passwd_matches(rows, identity, principal):
    expected = [str(number).encode("ascii") for number in principal]
    matches = [row for row in rows if row[0] == identity]
    return len(matches) == 1 and len(matches[0]) == 7 and matches[0][2:4] == expected


def layer_changes(raw, diff_id, watched):
    stream = DigestReader(raw, MAX_LAYER)
    definitions, drops = {}, []
    with tarfile.open(fileobj=stream, mode="r|", bufsize=64 * 1024, tarinfo=StrictTarInfo) as archive:
        for name, basename, member in member_names(archive):
            needed = watched(name)
            if needed:
                # Extra ACLs can change the permissions described by the three mode classes.
                check(not any(".acl." in key or ".posix_acl_" in key for key in member.pax_headers),
                      "unsupported-proof-acl")
            if basename.startswith(".wh."):
                check(regular(member) and member.size == 0, "invalid-whiteout")
                folder = name[:-len(basename)]
                if basename == ".wh..wh..opq":
                    drops.append((name, folder, True))
                else:
                    target = basename[4:]
                    check(target and target not in (".", ".."), "invalid-whiteout")
                    drops.append((name, folder + target, False))
            elif member.isdir():
                definitions[name] = ("dir", None, access_metadata(member))
            elif regular(member):
                sql = needed and name.startswith(SQLROOT) and (name.endswith(".sql") or name == JOURNAL)
                passwd = needed and name == PASSWD
                payload = None
                if sql or passwd:
                    check(member.size <= (MAX_JSON if sql else 64 * 1024),
                          "sql-file-limit" if sql else "runtime-account-mismatch")
                    with archive.extractfile(member) as stream_file:
                        data = stream_file.read(member.size + 1)
                    check(len(data) == member.size, "truncated-layer-member")
                    payload = hashbytes(data) if sql else [line.split(b":") for line in data.splitlines()
                                                          if line.partition(b":")[0] in RUNTIME_ACCOUNT.values()]
                definitions[name] = ("file" if sql or member.size > 0 else "unusable", payload,
                                     access_metadata(member) if needed else None)
            elif member.islnk():
                # A link must name an earlier regular member in this changeset, never
                # an inherited file, a named link or another link in a chain.
                target = archive_name(member.linkname)
                check(member.size == 0 and not watched(target)
                      and definitions.get(target, (None,))[0] in ("file", "unusable"),
                      "ambiguous-hardlink")
                # Ordinary same-layer hardlinks are allowed but cannot be a proof file.
                definitions[name] = ("hardlink", None)
            else:
                # Track all effective non-directory names, even unrelated symlinks.
                # Their targets are never traversed.
                definitions[name] = ("other", None)
        # tarfile stops at the first zero header; require a zero tail to reject a second tar payload.
        zero_tail(archive.fileobj)
    check(stream.hash.hexdigest() == diff_id[7:], "layer-diff-id-mismatch")
    return drops, definitions


def direct_parents(name, current, changes):
    for parent in parent_names(name):
        check(current.get(parent, ("dir",))[0] == "dir" and changes.get(parent, ("dir",))[0] == "dir",
              "non-directory-parent")


def merge_layer(tree, drops, definitions):
    # A whiteout marker must not traverse a link, including one it intends to
    # remove in this layer. Markers first operate on lower layers only.
    for marker, _, _ in drops:
        direct_parents(marker, tree, definitions)
    for _, target, opaque in drops:
        for name in tuple(tree):
            if (not opaque and (name == target or name.startswith(target + "/"))) or (
                opaque and name and name.startswith(target)
            ):
                tree.pop(name)
    for name in definitions:
        direct_parents(name, tree, definitions)
    for name, value in definitions.items():
        for parent in parent_names(name):
            tree.setdefault(parent, IMPLIED_DIRECTORY)
        if value[0] != "dir" and tree.get(name, (None,))[0] == "dir":
            for child in tuple(tree):
                if child.startswith(name + "/"):
                    tree.pop(child)
        tree[name] = value
        check(len(tree) <= MAX_EFFECTIVE_ENTRIES, "image-entry-limit")


def verify_access(tree, role, proofs, files, ancestors):
    principal = RUNTIME_IDS.get(role)
    if principal is None:
        return
    identity = RUNTIME_ACCOUNT.get(role)
    if identity:
        passwd = tree.get(PASSWD, (None,))
        check(passwd[0] == "file" and passwd_matches(passwd[1], identity, principal), "runtime-account-mismatch")
    check(permitted(tree.get("", IMPLIED_DIRECTORY)[2], principal, 0o1) and
          all(permitted(tree[p][2], principal, 0o1) for p in ancestors), "image-content-mismatch")
    for name in (*proofs, *files):
        # Node reads its JS and SQL; a directly executed shell script needs both bits.
        bits = 0o5 if name == "app/renderer-with-lock.sh" else 0o1 if name in EXECUTABLE_PROOFS else 0o4
        check(permitted(tree[name][2], principal, bits), "image-content-mismatch")


def verify_image(path, expected, source, platform, files, role):
    digest = expected["digest"]
    proofs = SCRIPT[role]
    with Layout(path).open() as layout:
        check(parse_json(layout.data("oci-layout")) == {"imageLayoutVersion": "1.0.0"}, "invalid-layout-version")
        index_bytes = layout.data("index.json")
        index = parse_json(index_bytes)
        selected = index.get("manifests")
        check(type(index.get("schemaVersion")) is int and index["schemaVersion"] == 2 and isinstance(selected, list) and len(selected) == 1 and
              index.get("mediaType", MEDIATYPE + "index.v1+json") == MEDIATYPE + "index.v1+json",
              "single-image-required")
        root, size, _ = descriptor(selected[0], {MEDIATYPE + "manifest.v1+json"})
        check(root == digest, "approved-manifest-mismatch")
        if "platform" in selected[0]:
            check(resolved_platform(selected[0]["platform"], platform), "platform-mismatch")
        manifest = load_json(layout, root, size)
        check(type(manifest.get("schemaVersion")) is int and manifest["schemaVersion"] == 2 and
              manifest.get("mediaType", MEDIATYPE + "manifest.v1+json") ==
              MEDIATYPE + "manifest.v1+json" and not ("subject" in manifest or "artifactType" in manifest),
              "invalid-image-manifest")
        config_id, config_size, _ = descriptor(manifest.get("config"), {MEDIATYPE + "config.v1+json"})
        config = load_json(layout, config_id, config_size)
        check(resolved_platform(config, platform), "platform-mismatch")
        runtime = config.get("config")
        check(isinstance(runtime, dict) and isinstance(runtime.get("Labels"), dict) and
              runtime["Labels"].get("org.opencontainers.image.revision") == source, "source-label-mismatch")
        rootfs, layers = config.get("rootfs"), manifest.get("layers")
        check(isinstance(layers, list) and 0 < len(layers) <= 1_000 and isinstance(rootfs, dict) and
              rootfs.get("type") == "layers" and isinstance(rootfs.get("diff_ids"), list) and
              len(rootfs["diff_ids"]) == len(layers) and all(match(DIGEST, d) for d in rootfs["diff_ids"]),
              "invalid-image-layers")
        parts = [descriptor(layer, {MEDIATYPE + "layer.v1.tar", MEDIATYPE + "layer.v1.tar+gzip"})
                 for layer in layers]
        needed = {root, config_id, *(d[0] for d in parts)}
        check(set(layout.entries) == {"oci-layout", "index.json", *("blobs/sha256/" + d[7:] for d in needed)},
              "blob-inventory")
        ancestors = {p for f in (*proofs, *files) for p in parent_names(f)}
        def watched(name):
            return name in ancestors or name in proofs or name in files or (not name and role in RUNTIME_IDS) or (
                name == PASSWD and role in RUNTIME_ACCOUNT
            ) or (
                files and name.startswith(SQLROOT) and name.count("/") == 2 and name.endswith(".sql")
            )
        tree, total = {}, 0
        for layer, diff_id in zip(parts, rootfs["diff_ids"]):
            total += layer[1]
            check(total <= MAX_LAYER, "image-size-limit")
            with layout.member("blobs/sha256/" + layer[0][7:]) as (handle, layer_size):
                check(layer_size == layer[1], "blob-size-mismatch")
                merge_layer(tree, *scan_layer(handle, layer, diff_id, watched))
        check(all(tree.get(f, (None,))[0] == "file" for f in proofs) and
              all(tree.get(p, (None,))[0] == "dir" for p in ancestors), "image-content-mismatch")
        if files:
            check({p: v[1] for p, v in tree.items() if p.startswith(SQLROOT) and
                   (p == JOURNAL or p.count("/") == 2 and p.endswith(".sql"))} == files and
                  all(tree.get(p, (None,))[0] == "file" for p in files), "image-migration-chain-mismatch")
        verify_access(tree, role, proofs, files, ancestors)
        result = {"manifestDigest": root, "configDigest": config_id, "indexSha256": hashbytes(index_bytes)}
        return result, parts, runtime


def verify_artifact_root(path, expected):
    check(stat.S_ISDIR(path.lstat().st_mode), "artifact-root-inventory")
    left = set(expected)
    for entry in path.iterdir():
        check(entry.name in left, "artifact-root-inventory")
        left.remove(entry.name)
    check(not left, "artifact-root-inventory")


def run(args):
    check(match(re.compile(HEX), args.pins_sha256), "invalid-approval-digest")
    with args.pins.open("rb") as approved:
        raw = approved.read(MAX_JSON + 1)
    check(hashbytes(raw) == args.pins_sha256, "approval-digest-mismatch")
    pins = parse_json(raw)
    check(set(pins) == {"version", "release", "sourceSha", "platform", "roles"} and
          type(pins["version"]) is int and pins["version"] == 1 and
          type(pins["release"]) is int and pins["release"] in (1, 2) and pins["platform"] == args.platform,
          "invalid-approval")
    roles = ROLES + (("renderer",) if pins["release"] == 2 else ())
    approved_roles = pins["roles"]
    check(isinstance(approved_roles, dict) and set(approved_roles) == set(roles), "role-inventory")
    for role in roles:
        value = approved_roles[role]
        check(isinstance(value, dict) and set(value) == {"artifact", "digest"} and
              match(ARTIFACT, value["artifact"]) and match(DIGEST, value["digest"]), "invalid-role-pin")
    check(all(approved_roles[role] == approved_roles["api"] for role in ("worker", "migrator")),
          "shared-api-image-required")
    images = [role for role in roles if role not in ("worker", "migrator")]
    check(len({approved_roles[r]["artifact"] for r in images}) == len(images) and
          len({approved_roles[r]["digest"] for r in images}) == len(images), "distinct-images-required")
    artifact_names = {approved_roles[role]["artifact"] for role in images}
    verify_artifact_root(args.artifacts, artifact_names)
    files, chain = source_chain(args.repo, pins["sourceSha"], pins["release"])
    receipt, verified = {}, {}
    for role in images:
        expected = approved_roles[role]
        result, layers, runtime = verify_image(args.artifacts / expected["artifact"], expected, pins["sourceSha"],
                                               args.platform, files if role in ("api", "file-cutover") else {},
                                               role)
        receipt[role], verified[role] = result, layers
        if role == "api":
            check(runtime.get("User") == "node" and runtime.get("WorkingDir") == "/app" and
                  runtime.get("Entrypoint") == ["/sbin/tini", "--"] and runtime.get("Cmd") == ["node", "dist/main.js"],
                  "invalid-api-config")
        if role == "file-cutover":
            check(runtime.get("User") == "root" and runtime.get("WorkingDir") == "/app" and
                  runtime.get("Entrypoint") == ["/sbin/tini", "--", "node", "dist/tools/file-cutover.js"],
                  "invalid-cutover-config")
            check(runtime["Labels"].get("org.opencontainers.image.base.digest") == approved_roles["api"]["digest"],
                  "cutover-base-digest-label-mismatch")
            check(len(layers) > len(verified["api"]) and layers[:len(verified["api"])] == verified["api"],
                  "cutover-api-base-mismatch")
        if role == "renderer":
            check(runtime.get("User") == "1000:1000" and runtime.get("Entrypoint") == ["node", "/app/renderer.mjs"],
                  "invalid-renderer-config")
    verify_artifact_root(args.artifacts, artifact_names)
    receipt["worker"] = receipt["migrator"] = receipt["api"]
    return {"version": 1, "kind": "oci-static-integrity", "release": pins["release"], "sourceSha": pins["sourceSha"],
            "platform": args.platform, "approvalSha256": args.pins_sha256,
            "journalSha256": files[JOURNAL], "migrations": chain, "roles": receipt}


class Arguments(argparse.ArgumentParser):
    def error(self, _message):
        self.exit(2, "OCI_VERIFY_REFUSED invalid-arguments\n")


def main():
    if sys.implementation.name != "cpython" or sys.version_info[:2] not in ((3, 12), (3, 13), (3, 14)):
        print("OCI_VERIFY_REFUSED unsupported-python-version", file=sys.stderr)
        return 1
    parser = Arguments(description=__doc__, allow_abbrev=False)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--artifacts", type=Path, required=True)
    parser.add_argument("--pins", type=Path, required=True)
    parser.add_argument("--pins-sha256", required=True)
    parser.add_argument("--platform", choices=("linux/amd64", "linux/arm64"), required=True)
    args = parser.parse_args()
    try:
        receipt = run(args)
    except Refused as error:
        print("OCI_VERIFY_REFUSED " + error.code, file=sys.stderr)
        return 1
    except (OSError, ValueError, EOFError, TypeError, tarfile.TarError, zlib.error, RecursionError):
        print("OCI_VERIFY_REFUSED invalid-input", file=sys.stderr)
        return 1
    print(json.dumps(receipt, sort_keys=True, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
