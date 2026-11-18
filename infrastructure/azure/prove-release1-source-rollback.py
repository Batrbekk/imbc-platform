#!/usr/bin/env python3
"""Prove coverage of one pinned deletion list; do not extract or deploy."""

import argparse
from collections import Counter
from contextlib import contextmanager
import hashlib
import hmac
import json
import os
import re
import secrets
import stat
import sys
import unicodedata


APP = b'/home/imbc/imbc-platform'
MARKERS = (b'.deployed-source-commit', b'.deployed-revision')
AUDIT_KINDS = {
    'tracked_file_unchanged', 'tracked_directory', 'unresolved_modified', 'unresolved_untracked',
    'unresolved_symlink', 'unresolved_special', 'unresolved_type_mismatch',
}
SHA1 = re.compile(r'[0-9a-f]{40}')
SHA256 = re.compile(r'[0-9a-f]{64}')
UUID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
PRIVATE_FILE = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
FORMAT = 'release1-source-rollback'
MAX_REPORT = 4 * 1024**2
MAX_MANIFEST = 32 * 1024**2
MAX_ARCHIVE = 8 * 1024**3 - 1
MAX_RECORDS = 100_000
MAX_TAR_HEADERS = 3 * (MAX_RECORDS + 1)
MAX_TAR_PATH_BYTES = 32 * 1024**2
MAX_TRAILER = 1024**2
MAX_EXT = 1024**2
BLOCK = 512
CHUNK = 1024**2
SOURCE_MODES = ('live', 'fixture')


class Refused(Exception):
    pass


def require(condition):
    if not condition:
        raise Refused


def matches(pattern, value):
    return type(value) is str and pattern.fullmatch(value) is not None


def pinned(raw, expected):
    require(matches(SHA256, expected) and hmac.compare_digest(hashlib.sha256(raw).hexdigest(), expected))


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result)
        result[key] = value
    return result


def document(raw):
    return json.loads(raw.decode('utf-8'), object_pairs_hook=unique_object)


def encoded_object(obj):
    return json.dumps(obj, ensure_ascii=True, sort_keys=True, separators=(',', ':'))


def fields(obj, keys):
    require(type(obj) is dict and set(obj) == set(keys))


def integer(value, maximum):
    return type(value) is int and 0 <= value <= maximum


def stamp(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_nlink, info.st_uid, info.st_gid,
            info.st_size, info.st_ctime_ns, info.st_mtime_ns)


def identity(info):
    return info.st_dev, info.st_ino


def parts(path):
    components = path.split(b'/')
    require(len(path) <= 4096 and len(components) <= 128
            and all(c not in (b'', b'.', b'..') and b'\0' not in c for c in components))
    return components


def clean_text(raw):
    require(not any(c < 32 or c == 127 for c in raw) and b'\\' not in raw)
    text = raw.decode('utf-8')
    require(not any(unicodedata.category(c) in ('Cc', 'Cf') for c in text))
    return text


def path_bytes(value):
    require(type(value) is str)
    raw = value.encode('utf-8')
    parts(raw)
    clean_text(raw)
    return raw


def link_text(raw):
    components = raw.rstrip(b'/').split(b'/')
    require(0 < len(raw) <= 4096 and len(components) <= 128
            and all(c not in (b'', b'..') for c in components))
    return clean_text(raw)


def absolute(value):
    raw = os.fsencode(value)
    require(raw.startswith(b'/') and raw != b'/')
    parts(raw[1:])
    return raw


def under(path, parent):
    return path == parent or path.startswith(parent + b'/')


def on_live_tree(path):
    return under(path, APP) or under(APP, path)


def live_identities():
    try:
        live = os.stat(APP, follow_symlinks=False)
    except FileNotFoundError:
        return set()
    return {identity(live)}


@contextmanager
def descend(root, components, forbidden=()):
    parent = os.dup(root)
    try:
        for name in components:
            first = os.stat(name, dir_fd=parent, follow_symlinks=False)
            require(stat.S_ISDIR(first.st_mode) and identity(first) not in forbidden)
            child = os.open(name, DIRECTORY, dir_fd=parent)
            try:
                require(identity(first) == identity(os.fstat(child)))
            except BaseException:
                os.close(child)
                raise
            os.close(parent)
            parent = child
        yield parent
    finally:
        os.close(parent)


@contextmanager
def root_directory(path, forbidden=()):
    original = os.open(b'/', DIRECTORY)
    try:
        directory = parts(path[1:]) if path != b'/' else ()
        with descend(original, directory, forbidden) as opened:
            yield opened
    finally:
        os.close(original)


@contextmanager
def sealed_file(path, limit, forbidden=(), readonly=False):
    directory, name = os.path.split(path)
    with root_directory(directory, forbidden) as root:
        fd = os.open(name, PRIVATE_FILE, dir_fd=root)
        with os.fdopen(fd, 'rb') as stream:
            meta = os.fstat(fd)
            modes = (0o600, 0o400) if readonly else (0o600,)
            require(stat.S_ISREG(meta.st_mode) and stat.S_IMODE(meta.st_mode) in modes
                    and meta.st_uid == os.geteuid() and meta.st_nlink == 1 and 0 < meta.st_size <= limit)
            yield stream, meta.st_size
            require(stamp(meta) == stamp(os.fstat(fd)) ==
                    stamp(os.stat(name, dir_fd=root, follow_symlinks=False)))


def marker(root, old):
    seen = {}
    for name in MARKERS:
        try:
            fd = os.open(name, PRIVATE_FILE, dir_fd=root)
        except FileNotFoundError:
            continue
        with os.fdopen(fd, 'rb') as stream:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_size in (40, 41))
            raw = stream.read(42)
            require(len(raw) == info.st_size and raw in (old.encode('ascii'), old.encode('ascii') + b'\n')
                    and stamp(info) == stamp(os.fstat(fd)) ==
                    stamp(os.stat(name, dir_fd=root, follow_symlinks=False)))
            seen[name] = stamp(info)
    require(seen)
    return seen


def report_inventory(raw, expected, source_mode):
    pinned(raw, expected)
    obj = document(raw)
    binding = ('serving_root', 'serving_root_device', 'serving_root_inode') if source_mode == 'live' else ()
    fields(obj, ('version', 'status', 'approved', 'counts', 'old_sha', 'candidate_sha', 'baseline_sha256', 'deletions',
                 *binding))
    require(type(obj['version']) is int and obj['version'] == (2 if binding else 1)
            and obj['status'] == 'classified_preview_only'
            and obj['approved'] is False and matches(SHA1, obj['old_sha']) and matches(SHA1, obj['candidate_sha'])
            and obj['old_sha'] != obj['candidate_sha'] and matches(SHA256, obj['baseline_sha256']))
    root = None
    if binding:
        require(obj['serving_root'] == APP.decode('ascii') and inode_pair([obj[key] for key in binding[1:]]))
        root = tuple(obj[key] for key in binding[1:])
    fields(obj['counts'], AUDIT_KINDS)
    require(all(integer(count, MAX_RECORDS) for count in obj['counts'].values())
            and type(obj['deletions']) is list and len(obj['deletions']) == sum(obj['counts'].values()) <= MAX_RECORDS)
    seen = set()
    observed = Counter(dict.fromkeys(AUDIT_KINDS, 0))
    for row in obj['deletions']:
        fields(row, ('path', 'classification'))
        path = path_bytes(row['path'])
        kind = row['classification']
        require(path not in seen and type(kind) is str and kind in AUDIT_KINDS)
        seen.add(path)
        observed[kind] += 1
    require(dict(observed) == obj['counts'])
    return obj['old_sha'], obj['candidate_sha'], sorted(seen), root


def sha_stream(stream, size):
    total = size
    checksum = hashlib.sha256()
    while total:
        data = stream.read(min(CHUNK, total))
        require(data)
        checksum.update(data)
        total -= len(data)
    return checksum.hexdigest()


def owner(value):
    return integer(value, 2**32 - 2)


def inode_pair(value):
    return (type(value) is list and len(value) == 2 and integer(value[0], 2**64 - 1)
            and integer(value[1], 2**64 - 1) and value[1] > 0)


def inspect_entry(root, path, remaining, forbidden=()):
    *directory, name = parts(path)
    with descend(root, directory, forbidden) as parent:
        initial = os.stat(name, dir_fd=parent, follow_symlinks=False)
        mode = initial.st_mode
        require(identity(initial) not in forbidden and owner(initial.st_uid) and owner(initial.st_gid))
        entry = {'path': path.decode('utf-8'), 'mode': stat.S_IMODE(mode),
                 'uid': initial.st_uid, 'gid': initial.st_gid}
        if stat.S_ISREG(mode):
            require(initial.st_nlink == 1 and integer(initial.st_size, remaining))
            fd = os.open(name, PRIVATE_FILE | getattr(os, 'O_NOATIME', 0), dir_fd=parent)
            with os.fdopen(fd, 'rb') as stream:
                require(stamp(initial) == stamp(os.fstat(fd)))
                entry.update(kind='file', bytes=initial.st_size, sha256=sha_stream(stream, initial.st_size))
                require(not stream.read(1) and stamp(initial) == stamp(os.fstat(fd)))
        elif stat.S_ISDIR(mode):
            entry['kind'] = 'directory'
        elif stat.S_ISLNK(mode):
            require(initial.st_nlink == 1)
            entry.update(kind='symlink', target=link_text(os.readlink(name, dir_fd=parent)))
        else:
            raise Refused
        require(stamp(initial) == stamp(os.stat(name, dir_fd=parent, follow_symlinks=False)))
        return entry, stamp(initial)


def inspect_paths(root, paths, forbidden=(), capture_budget=None, match=None):
    require((capture_budget is None) != (match is None))
    start = stamp(os.fstat(root))
    all_entries = []
    expected = {}
    remaining = MAX_ARCHIVE
    for path in paths:
        entry, before = inspect_entry(root, path, remaining, forbidden)
        if match is None:
            capture_budget -= len(encoded_object(entry)) + bool(all_entries)
            require(capture_budget >= 0)
            all_entries.append(entry)
        else:
            require(entry == match[path])
        expected[path] = before
        remaining -= entry.get('bytes', 0)
    for path, before in expected.items():
        *directories, name = parts(path)
        with descend(root, directories, forbidden) as parent:
            require(stamp(os.stat(name, dir_fd=parent, follow_symlinks=False)) == before)
    require(stamp(os.fstat(root)) == start)
    return all_entries


def publish(path, raw, forbidden):
    directory, name = os.path.split(path)
    with root_directory(directory, forbidden) as parent:
        info = os.fstat(parent)
        require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700)
        temporary = b'.rollback-proof-' + secrets.token_hex(16).encode('ascii')
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
        linked = False
        try:
            with os.fdopen(fd, 'wb') as stream:
                stream.write(raw)
                stream.flush()
                os.fsync(fd)
            os.link(temporary, name, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
            linked = True
            os.unlink(temporary, dir_fd=parent)
            os.fsync(parent)
        except BaseException:
            for member in (temporary, name) if linked else (temporary,):
                try:
                    os.unlink(member, dir_fd=parent)
                except OSError:
                    pass
            raise


def capture(args):
    source = absolute(args.source_root)
    output = absolute(args.manifest)
    report_path = absolute(args.report)
    require(args.source_mode in SOURCE_MODES and not on_live_tree(output) and not under(output, source)
            and not on_live_tree(report_path))
    live = args.source_mode == 'live'
    require(source == APP if live else not on_live_tree(source))
    live_set = live_identities()
    forbidden = set() if live else live_set
    with sealed_file(report_path, MAX_REPORT, live_set) as (report, size):
        raw = report.read(size + 1)
        require(len(raw) == size)
        old, candidate, paths, binding = report_inventory(raw, args.report_sha256, args.source_mode)
        with root_directory(source, forbidden) as root:
            here = identity(os.fstat(root))
            require(not live or here == binding)
            manifest = {
                'version': 2, 'kind': FORMAT, 'checkpoint_id': args.checkpoint_id,
                'report_sha256': args.report_sha256, 'old_sha': old, 'candidate_sha': candidate,
                'source_mode': args.source_mode, 'source_root_identity': list(here), 'paths': [],
            }
            # Size of the canonical JSON with empty paths, including its final LF.
            budget = MAX_MANIFEST - len(encoded_object(manifest)) - 1
            require(budget >= 0)
            original_marker = marker(root, old)
            entries = inspect_paths(root, paths, forbidden, capture_budget=budget)
            require(marker(root, old) == original_marker)
            with root_directory(source, forbidden) as confirm:
                require(identity(os.fstat(confirm)) == here)
    manifest['paths'] = entries
    raw = (encoded_object(manifest) + '\n').encode('ascii')
    require(len(raw) <= MAX_MANIFEST)
    publish(output, raw, live_set | {here})
    return len(entries), hashlib.sha256(raw).hexdigest()


def read_manifest(args, forbidden):
    path = absolute(args.manifest)
    require(not on_live_tree(path))
    with sealed_file(path, MAX_MANIFEST, forbidden) as (stream, size):
        raw = stream.read(size + 1)
        require(len(raw) == size)
        pinned(raw, args.manifest_sha256)
    obj = document(raw)
    fields(obj, ('version', 'kind', 'checkpoint_id', 'report_sha256', 'old_sha', 'candidate_sha', 'source_mode',
                 'source_root_identity', 'paths'))
    require(type(obj['version']) is int and obj['version'] == 2 and obj['kind'] == FORMAT
            and obj['checkpoint_id'] == args.checkpoint_id and matches(SHA256, obj['report_sha256'])
            and matches(SHA1, obj['old_sha']) and matches(SHA1, obj['candidate_sha'])
            and obj['old_sha'] != obj['candidate_sha'] and obj['source_mode'] in SOURCE_MODES
            and obj['source_mode'] == args.expected_source_mode)
    source = obj['source_root_identity']
    require(inode_pair(source))
    require(type(obj['paths']) is list and len(obj['paths']) <= MAX_RECORDS)
    selected = {}
    total = 0
    for entry in obj['paths']:
        require(type(entry) is dict)
        kind = entry.get('kind')
        extra = ('bytes', 'sha256') if kind == 'file' else ('target',) if kind == 'symlink' else ()
        fields(entry, ('path', 'kind', 'mode', 'uid', 'gid', *extra))
        path = path_bytes(entry['path'])
        require(path not in selected and kind in ('file', 'directory', 'symlink')
                and integer(entry['mode'], 0o7777) and owner(entry['uid']) and owner(entry['gid']))
        if kind == 'file':
            require(integer(entry['bytes'], MAX_ARCHIVE) and matches(SHA256, entry['sha256']))
            total += entry['bytes']
            require(total <= MAX_ARCHIVE)
        elif kind == 'symlink':
            require(type(entry['target']) is str)
            link_text(entry['target'].encode('utf-8'))
        selected[path] = entry
    check_ancestors({path: row['kind'] for path, row in selected.items()})
    return selected, tuple(source)


def restored(args):
    physical = absolute(args.restore_root)
    require(not on_live_tree(physical))
    forbidden = live_identities()
    selected, source = read_manifest(args, forbidden)
    forbidden.add(source)
    with root_directory(physical, forbidden) as root:
        inspect_paths(root, selected, forbidden, match=selected)
        with root_directory(physical, forbidden) as final:
            require(identity(os.fstat(final)) == identity(os.fstat(root)))
    return len(selected), args.manifest_sha256


def check_ancestors(kinds):
    for path in kinds:
        while b'/' in path:
            path = path.rsplit(b'/', 1)[0]
            require(kinds.get(path, 'directory') == 'directory')


def tar_number(raw, signed=False):
    if raw[0] == 0x80:
        return int.from_bytes(raw[1:], 'big')
    if signed and raw[0] == 0xff:
        return int.from_bytes(raw, 'big', signed=True)
    value = raw.rstrip(b'\0 ').lstrip(b' ')
    require(re.fullmatch(rb'[0-7]+', value) is not None)
    return int(value, 8)


def tar_string(raw):
    value, sep, tail = raw.partition(b'\0')
    require(not sep or not any(tail))
    return value


def tar_header(head):
    magic = head[257:265]
    require(magic in (b'ustar\0' + b'00', b'ustar  \0'))
    require(tar_number(head[148:156]) == sum(head[:148]) + 8 * ord(' ') + sum(head[156:]))
    name = tar_string(head[:100])
    prefix = tar_string(head[345:500]) if magic == b'ustar\0' + b'00' else b''
    mode = tar_number(head[100:108])
    uid = tar_number(head[108:116])
    gid = tar_number(head[116:124])
    mtime = tar_number(head[136:148], signed=True)
    require(name and integer(mode, 0o7777) and owner(uid) and owner(gid) and -(2**63) <= mtime < 2**63)
    for device in (head[329:337], head[337:345]):
        # Regular/device-free GNU and POSIX headers use zero (or blank) here.
        require(not device.strip(b'\0 ') or tar_number(device) == 0)
    tar_string(head[265:297])  # uname
    tar_string(head[297:329])  # gname
    return (prefix + b'/' + name if prefix else name, head[156:157],
            mode, uid, gid, tar_number(head[124:136]), tar_string(head[157:257]))


def archive_path(raw, directory, text=True):
    if raw in (b'.', b'./'):
        require(directory)
        return b''
    if raw.startswith(b'./'):
        raw = raw[2:]
    if raw.endswith(b'/'):
        require(directory)
        raw = raw[:-1]
    parts(raw)
    if text:
        clean_text(raw)
    else:
        require(not any(c < 32 or c == 127 for c in raw) and b'\\' not in raw)
    return raw


def pax_time(raw):
    # GNU/POSIX timestamps are signed decimal seconds with an optional fraction.
    # Keep parsing exact and bounded; GNU tar typically emits nine fractional digits.
    value = re.fullmatch(rb'(-?[0-9]{1,19})(?:\.([0-9]{1,18}))?', raw)
    require(value is not None)
    seconds = int(value[1])
    minimum = -(2**63)
    require(minimum <= seconds < 2**63
            and (seconds != minimum or not (value[2] or b'').strip(b'0')))


def pax_fields(raw, global_header):
    offset = 0
    values = {}
    times = {b'ctime', b'atime', b'mtime'}
    metadata = {b'uname', b'gname', b'charset', b'hdrcharset', b'comment',
                b'SCHILY.acl.access', b'SCHILY.acl.default'}
    overrides = {b'path', b'linkpath', b'uid', b'gid', b'size'}
    accepted = set()
    while offset < len(raw):
        end = raw.find(b' ', offset, offset + 10)
        require(end > offset and re.fullmatch(rb'[1-9][0-9]{0,7}', raw[offset:end]))
        limit = offset + int(raw[offset:end])
        require(end + 3 < limit <= len(raw) and raw[limit - 1:limit] == b'\n')
        key, sep, value = raw[end + 1:limit - 1].partition(b'=')
        require(sep and key not in accepted and (key in metadata or key in overrides or key in times
                or re.fullmatch(rb'SCHILY\.xattr\.[a-zA-Z0-9_.-]+', key)))
        accepted.add(key)
        if key in times:
            pax_time(value)
        elif key in overrides:
            require(not global_header and value)
            values[key] = value
        offset = limit
    require(accepted)
    return values


def decimal(raw, limit):
    require(re.fullmatch(rb'(?:0|[1-9][0-9]{0,11})', raw))
    result = int(raw)
    require(result <= limit)
    return result


def read_exact(stream, count):
    raw = stream.read(count)
    require(len(raw) == count)
    return raw


class ArchiveRead:
    """Hash exactly what the structural pass consumes from its one open descriptor."""

    def __init__(self, stream):
        self.stream = stream
        self.checksum = hashlib.sha256()
        self.length = 0

    def read(self, count):
        raw = self.stream.read(count)
        self.length += len(raw)
        self.checksum.update(raw)
        return raw

    def tell(self):
        return self.length

    def discard(self, size):
        while size:
            count = min(size, CHUNK)
            read_exact(self, count)
            size -= count


def tar_padding(stream, size):
    require(not any(read_exact(stream, -size % BLOCK)))


def verify_tar(stream, length, selected):
    require(length % BLOCK == 0)
    seen = {}
    pending = {}
    dialect = None
    headers = 0
    path_bytes_seen = 0
    members = 0
    matched = set()
    while True:
        raw = read_exact(stream, BLOCK)
        if not any(raw):
            require(not dialect and length - stream.tell() <= MAX_TRAILER
                    and length - stream.tell() >= BLOCK and not any(read_exact(stream, length - stream.tell()))
                    and not stream.read(1))
            break
        headers += 1
        require(headers <= MAX_TAR_HEADERS)
        raw_name, flag, mode, uid, gid, size, target = tar_header(raw)
        require(integer(size, MAX_ARCHIVE))
        if flag in (b'x', b'g', b'L', b'K'):
            require(0 < size <= MAX_EXT and not target and stream.tell() + size + (-size % BLOCK) <= length)
            extension = read_exact(stream, size)
            tar_padding(stream, size)
            if flag in (b'x', b'g'):
                require(not dialect)
                pending = pax_fields(extension, flag == b'g')
                dialect = 'pax' if flag == b'x' else None
            else:
                key = b'path' if flag == b'L' else b'linkpath'
                require(dialect in (None, 'gnu') and key not in pending and raw_name == b'././@LongLink'
                        and extension.endswith(b'\0') and b'\0' not in extension[:-1])
                pending[key] = extension[:-1]
                dialect = 'gnu'
            continue
        kinds = {b'0': 'file', b'\0': 'file', b'5': 'directory', b'2': 'symlink'}
        require(flag in kinds)
        kind = kinds[flag]
        if b'path' in pending:
            archive_path(raw_name, flag == b'5', text=False)
        path = archive_path(pending.get(b'path', raw_name), flag == b'5')
        if b'uid' in pending:
            uid = decimal(pending[b'uid'], 2**32 - 2)
        if b'gid' in pending:
            gid = decimal(pending[b'gid'], 2**32 - 2)
        if b'size' in pending:
            size = decimal(pending[b'size'], MAX_ARCHIVE)
        if path:
            members += 1
        path_bytes_seen += len(path)
        require(owner(uid) and owner(gid) and path not in seen and members <= MAX_RECORDS
                and path_bytes_seen <= MAX_TAR_PATH_BYTES)
        require(stream.tell() + size + (-size % BLOCK) <= length and (kind == 'file' or size == 0))
        if b'linkpath' in pending and target:
            link_text(target)
        actual_target = pending.get(b'linkpath', target)
        require(bool(actual_target) == (kind == 'symlink'))
        observed = {'path': path.decode('utf-8'), 'kind': kind, 'mode': mode, 'uid': uid, 'gid': gid}
        if kind == 'symlink':
            observed['target'] = link_text(actual_target)
        seen[path] = kind
        if path in selected:
            expected = selected[path]
            if kind == 'file':
                require(expected['kind'] == kind and expected['bytes'] == size)
                observed.update(bytes=size, sha256=sha_stream(stream, size))
            require(observed == expected)
            matched.add(path)
        else:
            stream.discard(size)
        tar_padding(stream, size)
        pending = {}
        dialect = None
    require(matched == set(selected))
    check_ancestors(seen)


def archive(args):
    path = absolute(args.archive)
    require(not on_live_tree(path) and matches(SHA256, args.archive_sha256))
    expected_bytes = decimal(args.archive_bytes.encode('ascii'), MAX_ARCHIVE)
    require(expected_bytes > 0)
    forbidden = live_identities()
    selected, source = read_manifest(args, forbidden)
    forbidden.add(source)
    with sealed_file(path, MAX_ARCHIVE, forbidden, readonly=True) as (stream, length):
        require(length == expected_bytes)
        reader = ArchiveRead(stream)
        verify_tar(reader, length, selected)
        checksum = reader.checksum.hexdigest()
        require(reader.length == length and hmac.compare_digest(checksum, args.archive_sha256))
    return len(selected), args.manifest_sha256, checksum, length


class Arguments(argparse.ArgumentParser):
    def error(self, _):
        self.exit(2, 'IMBC_SOURCE_ROLLBACK_PROOF=refused\n')


def main(argv):
    parser = Arguments(description=__doc__, allow_abbrev=False)
    commands = parser.add_subparsers(dest='action', required=True, parser_class=Arguments)
    for action in ('capture', 'verify-archive', 'verify-restored'):
        command = commands.add_parser(action, allow_abbrev=False)
        command.add_argument('--checkpoint-id', required=True)
        command.add_argument('--manifest', required=True)
        if action == 'capture':
            command.add_argument('--report', required=True)
            command.add_argument('--report-sha256', required=True)
            command.add_argument('--source-root', required=True)
            command.add_argument('--source-mode', required=True, choices=SOURCE_MODES)
        else:
            command.add_argument('--manifest-sha256', required=True)
            command.add_argument('--expected-source-mode', required=True, choices=SOURCE_MODES)
            if action == 'verify-archive':
                command.add_argument('--archive', required=True)
                command.add_argument('--archive-sha256', required=True)
                command.add_argument('--archive-bytes', required=True)
            else:
                command.add_argument('--restore-root', required=True)
    args = parser.parse_args(argv)
    os.umask(0o077)
    try:
        require(matches(UUID, args.checkpoint_id))
        operation = {'capture': capture, 'verify-archive': archive, 'verify-restored': restored}[args.action]
        count, checksum, *archive_receipt = operation(args)
        source_mode = args.source_mode if args.action == 'capture' else args.expected_source_mode
        receipt = {'status': args.action + '-compared' if args.action != 'capture' else 'manifest-captured',
                   'paths': count, 'manifest_sha256': checksum, 'source_mode': source_mode,
                   'aggregate_only': source_mode == 'fixture', 'quiescence_verified': False, 'approved': False}
        if archive_receipt:
            receipt.update(archive_sha256=archive_receipt[0], archive_bytes=archive_receipt[1])
        print(json.dumps(receipt, separators=(',', ':')))
    except (OSError, Refused, ValueError, RuntimeError, TypeError, KeyError):
        print('IMBC_SOURCE_ROLLBACK_PROOF=refused', file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print('IMBC_SOURCE_ROLLBACK_PROOF=refused', file=sys.stderr)
        return 130
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
