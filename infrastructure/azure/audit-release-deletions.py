#!/usr/bin/env python3
"""Classify a successful rsync dry-run; never authorize or perform changes."""

import hashlib
import hmac
import json
import os
import re
import secrets
import stat
import sys
import unicodedata
from contextlib import contextmanager


MARKERS = (b".deployed-source-commit", b".deployed-revision")
SHA1 = re.compile(rb"[0-9a-f]{40}")
SHA256 = re.compile(r"[0-9a-f]{64}")
SERVING_ROOT = "/home/imbc/imbc-platform"
ROOT_ID = re.compile(r"[0-9]{1,20}:[1-9][0-9]{0,19}")
MAX_BASELINE = 32 * 1024 * 1024
MAX_PREVIEW = 4 * 1024 * 1024
MAX_RECORDS = 100_000
MAX_PATH = 4096
MAX_LINE = MAX_PATH * 2 + 512
MAX_PATH_DEPTH = 128
MAX_FILE = 256 * 1024 * 1024
MAX_HASHED = 1024 * 1024 * 1024
BLOCK = 1024 * 1024
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
FILE = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
TREE = re.compile(rb"(040000 tree|100644 blob|100755 blob|120000 blob|160000 commit) ([0-9a-f]{40})")
GNU_PROTECTED = b"cannot delete non-empty directory: "
APPLE_PROTECTED = re.compile(rb"rsync\([0-9]{1,10}\): warning: (.+): not empty, cannot delete")
KINDS = (
    "tracked_file_unchanged",
    "tracked_directory",
    "unresolved_modified",
    "unresolved_untracked",
    "unresolved_symlink",
    "unresolved_special",
    "unresolved_type_mismatch",
)


class Refused(Exception):
    pass


def require(condition):
    if not condition:
        raise Refused


def path_parts(raw):
    parts = raw.split(b"/")
    require(len(raw) <= MAX_PATH and len(parts) <= MAX_PATH_DEPTH
            and all(part not in (b"", b".", b"..") and b"\0" not in part for part in parts))
    return parts


@contextmanager
def directory_from(root, parts):
    fd = os.dup(root)
    try:
        for part in parts:
            child = os.open(part, DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


@contextmanager
def argument_directory(path):
    raw = os.fsencode(path)
    base = b"/" if raw.startswith(b"/") else b"."
    relative = raw.strip(b"/") if base == b"/" else raw.rstrip(b"/")
    parts = [] if (base == b"/" and not relative) or relative == b"." else path_parts(relative)
    root = os.open(base, DIRECTORY)
    try:
        with directory_from(root, parts) as fd:
            yield fd
    finally:
        os.close(root)


def stable(meta):
    return meta.st_dev, meta.st_ino, meta.st_mode, meta.st_size, meta.st_mtime_ns, meta.st_ctime_ns


def bounded_read(fd, size):
    with os.fdopen(os.dup(fd), "rb") as stream:
        return stream.read(size)


def read_markers(root, old):
    found = {}
    for name in MARKERS:
        try:
            fd = os.open(name, FILE, dir_fd=root)
        except FileNotFoundError:
            continue
        try:
            before = os.fstat(fd)
            require(stat.S_ISREG(before.st_mode) and before.st_size in (40, 41))
            require(bounded_read(fd, 42) in (old, old + b"\n"))
            require(stable(before) == stable(os.fstat(fd)) ==
                    stable(os.stat(name, dir_fd=root, follow_symlinks=False)))
            found[name] = stable(before)
        finally:
            os.close(fd)
    require(found)
    return found


def read_baseline(path, expected):
    require(SHA256.fullmatch(expected))
    parent, name = os.path.split(path)
    require(name not in ("", ".", ".."))
    with argument_directory(parent or ".") as root:
        fd = os.open(name, FILE, dir_fd=root)
        try:
            before = os.fstat(fd)
            require(stat.S_ISREG(before.st_mode) and 0 <= before.st_size <= MAX_BASELINE
                    and before.st_uid in (0, os.geteuid()) and stat.S_IMODE(before.st_mode) == 0o600)
            raw = bounded_read(fd, MAX_BASELINE + 1)
            require(len(raw) == before.st_size and stable(before) == stable(os.fstat(fd)) ==
                    stable(os.stat(name, dir_fd=root, follow_symlinks=False)))
        finally:
            os.close(fd)
    require(hmac.compare_digest(hashlib.sha256(raw).hexdigest(), expected))
    require(not raw or raw.endswith(b"\0"))
    records = raw[:-1].split(b"\0") if raw else ()
    require(len(records) <= MAX_RECORDS)
    baseline = {}
    for record in records:
        header, sep, path = record.partition(b"\t")
        entry = TREE.fullmatch(header)
        require(sep and entry is not None)
        path_parts(path)
        require(path not in baseline)
        baseline[path] = entry.group(1)[:6], entry.group(2)
    return baseline


def preview_path(raw):
    directory = raw.endswith(b"/")
    path = raw[:-1] if directory else raw
    path_parts(path)
    require(b"\\" not in path and not any(byte < 32 or byte == 127 for byte in path))
    name = path.decode("utf-8")
    require(not any(unicodedata.category(char) in ("Cc", "Cf") for char in name))
    return path, directory


def parse_entry(line, width):
    deletion = b"*deleting" + b" " * (width - 8)
    if line.startswith(deletion):
        return True, preview_path(line[len(deletion):])
    item = line[:width]
    fields = b"cstpoguax"[:width - 2]
    require(len(line) > width + 1 and line[width:width + 1] == b" "
            and item[:1] in (b"<", b">", b"c", b"h", b".")
            and item[1:2] in (b"f", b"d", b"L", b"D", b"S")
            and all(value in b".+ ?" or value == field or (field == ord("t") and value == ord("T"))
                    for value, field in zip(item[2:], fields)))
    raw = line[width + 1:]
    if raw == b"./":
        require(item[1:2] == b"d")
        return False, (b".", True)
    path, directory = preview_path(raw)
    require(directory == (item[1:2] == b"d"))
    return False, (path, directory)


def path_info(root, path):
    parts = path_parts(path)
    with directory_from(root, parts[:-1]) as parent:
        return os.stat(parts[-1], dir_fd=parent, follow_symlinks=False)


def protected_directory(line, destination, dialect):
    if dialect == "gnu" and line.startswith(GNU_PROTECTED):
        return preview_path(line[len(GNU_PROTECTED):])[0]
    match = APPLE_PROTECTED.fullmatch(line) if dialect == "openrsync" else None
    if match:
        item = match.group(1)
        root = os.path.abspath(os.fsencode(destination)).rstrip(b"/")
        for prefix in (root + b"//./", root + b"/./"):
            if item.startswith(prefix):
                return preview_path(item[len(prefix):])[0]
        raise Refused
    return None


def read_preview(stream, root, destination, dialect):
    require(dialect in ("gnu", "openrsync"))
    # The caller pins the producer. Never infer padding from whichever
    # destination filenames are still present after the dry run.
    width = 11 if dialect == "gnu" else 9
    deletions, updates, blocked = {}, set(), set()
    total = lines = 0
    while line := stream.readline(MAX_LINE + 1):
        total += len(line)
        lines += 1
        require(len(line) <= MAX_LINE and total <= MAX_PREVIEW and lines <= MAX_RECORDS and line.endswith(b"\n"))
        retained = protected_directory(line[:-1], destination, dialect)
        if retained is not None:
            # Rsync reports this on stdout success when an exclude protects
            # a child. The warning is evidence against deletion, not a result.
            require(stat.S_ISDIR(path_info(root, retained).st_mode))
            blocked.add(retained)
            continue
        deleting, (path, is_directory) = parse_entry(line[:-1], width)
        if deleting:
            require(path not in deletions)
            deletions[path] = is_directory
        else:
            require(path not in updates)
            updates.add(path)
    require(not blocked.intersection(deletions))
    known = {path: path_info(root, path) for path in deletions}
    require(all(stat.S_ISDIR(meta.st_mode) == deletions[path] for path, meta in known.items()))
    return known


def tracked_oid(root, path, info):
    parts = path_parts(path)
    with directory_from(root, parts[:-1]) as parent:
        fd = os.open(parts[-1], FILE, dir_fd=parent)
        try:
            before = os.fstat(fd)
            require(stat.S_ISREG(before.st_mode) and stable(info) == stable(before))
            checksum = hashlib.sha1(usedforsecurity=False)
            checksum.update(b"blob " + str(before.st_size).encode("ascii") + b"\0")
            left = before.st_size
            while left:
                data = os.read(fd, min(left, BLOCK))
                require(data)
                checksum.update(data)
                left -= len(data)
            require(not os.read(fd, 1) and stable(before) == stable(os.fstat(fd)) ==
                    stable(os.stat(parts[-1], dir_fd=parent, follow_symlinks=False)))
            return checksum.hexdigest().encode("ascii")
        finally:
            os.close(fd)


def classify(root, baseline, paths):
    counts = dict.fromkeys(KINDS, 0)
    rows = []
    hashed = 0
    for path, info in sorted(paths.items()):
        mode = info.st_mode
        entry = baseline.get(path)
        if stat.S_ISLNK(mode):
            category = "unresolved_symlink"
        elif not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)):
            category = "unresolved_special"
        elif entry is None:
            category = "unresolved_untracked"
        elif stat.S_ISDIR(mode):
            category = "tracked_directory" if entry[0] == b"040000" else "unresolved_type_mismatch"
        elif entry[0] not in (b"100644", b"100755"):
            category = "unresolved_type_mismatch"
        elif stat.S_IMODE(mode) != int(entry[0][-3:], 8):
            category = "unresolved_modified"
        else:
            hashed += info.st_size
            require(0 <= info.st_size <= MAX_FILE and hashed <= MAX_HASHED)
            category = ("tracked_file_unchanged" if hmac.compare_digest(tracked_oid(root, path, info), entry[1])
                        else "unresolved_modified")
        counts[category] += 1
        rows.append({"path": path.decode("utf-8"), "classification": category})
    # Rsync is a preview, so all referenced entries must still point to
    # the same objects after classification, including unread extras.
    require(all(stable(path_info(root, path)) == stable(meta) for path, meta in paths.items()))
    return counts, rows


def publish(root, report):
    info = os.fstat(root)
    require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700)
    data = (json.dumps(report, ensure_ascii=True, separators=(",", ":"), sort_keys=True) + "\n").encode("ascii")
    result = "deletion-audit-" + secrets.token_hex(16) + ".json"
    temporary = "." + result + ".part"
    fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600, dir_fd=root)
    linked = False
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        # Publish without replacing any existing file and without ever
        # reopening the audit directory by name.
        os.link(temporary, result, src_dir_fd=root, dst_dir_fd=root, follow_symlinks=False)
        linked = True
        os.unlink(temporary, dir_fd=root)
        os.fsync(root)
    except BaseException:
        for name in (temporary, result) if linked else (temporary,):
            try:
                os.unlink(name, dir_fd=root)
            except OSError:
                pass
        raise
    return result, hashlib.sha256(data).hexdigest()


def revision(raw):
    value = raw.encode("ascii")
    require(SHA1.fullmatch(value))
    return value


def serving_root_facts(app, path):
    require(os.geteuid() == 0 and path == SERVING_ROOT)
    info = os.fstat(app)
    pair = f"{info.st_dev}:{info.st_ino}"
    require(ROOT_ID.fullmatch(pair))
    return pair, {
        "serving_root": path,
        "serving_root_device": info.st_dev,
        "serving_root_inode": info.st_ino,
    }


def compare(baseline_file, baseline_sha, app_dir, audit_root, old_sha, candidate_sha, dialect, root_id=None):
    old = revision(old_sha)
    revision(candidate_sha)
    with argument_directory(app_dir) as app, argument_directory(audit_root) as audit:
        binding = {}
        if root_id is not None:
            current, binding = serving_root_facts(app, app_dir)
            require(current == root_id)
        markers = read_markers(app, old)
        baseline = read_baseline(baseline_file, baseline_sha)
        paths = read_preview(sys.stdin.buffer, app, app_dir, dialect)
        counts, rows = classify(app, baseline, paths)
        require(read_markers(app, old) == markers)
        if root_id is not None:
            with argument_directory(app_dir) as current_app:
                require(serving_root_facts(current_app, app_dir)[0] == root_id
                        and read_markers(current_app, old) == markers)
        receipt = {"status": "classified_preview_only", "approved": False, "counts": counts}
        name, checksum = publish(audit, {
            **receipt, **binding, "version": 2 if binding else 1, "old_sha": old_sha, "candidate_sha": candidate_sha,
            "baseline_sha256": baseline_sha, "deletions": rows,
        })
        print(json.dumps({**receipt, "report": name, "report_sha256": checksum}, separators=(",", ":")))


def main(args):
    os.umask(0o077)
    try:
        if len(args) == 3 and args[0] in ("marker", "serving-root-identity"):
            old = revision(args[2])
            with argument_directory(args[1]) as app:
                read_markers(app, old)
                if args[0] == "serving-root-identity":
                    print(serving_root_facts(app, args[1])[0])
        elif len(args) in (8, 9) and args[0] == "compare":
            compare(*args[1:])
        else:
            raise Refused
    except (Refused, OSError, UnicodeError, ValueError):
        print("IMBC_RELEASE_DELETION_AUDIT=refused", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("IMBC_RELEASE_DELETION_AUDIT=refused", file=sys.stderr)
        return 130
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
