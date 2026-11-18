#!/usr/bin/env python3
"""Record the first potentially changing command of the Azure dev R1 transition."""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import sys


STATE = Path('/var/lib/imbc-release-gates')
LOCK = Path('/run/imbc-deploy.lock')
SOURCE = Path('/home/imbc/imbc-platform')
BASE = '335ef02ba5ce1436a3e184c8f20729a08a9f3707'
MARKER = 'azure-dev-release1-from-0010.started.json'
PART = '.azure-dev-release1-from-0010.started.part-'
SCOPE = 'azure-dev-compose-release1-from-0010'
SHA = r'[a-f0-9]{64}'
UUID = r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
UTC = r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z'
CAP = 4096


class Refused(Exception):
    """Reason codes contain no input values."""


def match(pattern, value):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def validate(payload):
    shapes = {'checkpointId': UUID, 'candidate': r'[a-f0-9]{40}', 'ciphertextSha256': SHA,
              'restoreReceiptSha256': SHA, 'linuxBootId': UUID, 'recordedUtc': UTC}
    if (not isinstance(payload, dict) or set(payload) != {'version', 'scope', 'source', *shapes}
            or type(payload['version']) is not int or payload['version'] != 1
            or payload['scope'] != SCOPE or payload['source'] != BASE or payload['candidate'] == BASE
            or any(not match(pattern, payload[key]) for key, pattern in shapes.items())):
        raise Refused('invalid_record')
    try:
        datetime.strptime(payload['recordedUtc'], '%Y-%m-%dT%H:%M:%SZ')
    except ValueError:
        raise Refused('invalid_record') from None


def can_open_state(root, uid):
    parent = root.parent.lstat()
    if not stat.S_ISDIR(parent.st_mode) or parent.st_uid != uid or parent.st_mode & 0o022:
        raise Refused('invalid_state_parent')
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    shape = os.fstat(fd)
    if shape.st_uid != uid or stat.S_IMODE(shape.st_mode) != 0o700:
        os.close(fd)
        raise Refused('invalid_state_directory')
    return fd


def sync_state_anchor(root, statefd, uid):
    """Ensure even a newly prepared state directory survives a crash."""
    parentfd = os.open(root.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        parent = os.fstat(parentfd)
        link = os.stat(root.name, dir_fd=parentfd, follow_symlinks=False)
        target = os.fstat(statefd)
        if (parent.st_uid != uid or parent.st_mode & 0o022 or not stat.S_ISDIR(link.st_mode)
                or (link.st_dev, link.st_ino) != (target.st_dev, target.st_ino)):
            raise Refused('state_directory_identity')
        os.fsync(parentfd)
    finally:
        os.close(parentfd)


def unique_object(pairs):
    d = dict(pairs)
    if len(d) != len(pairs):
        raise Refused('invalid_record')
    return d


def existing(dirfd, uid):
    if any(entry.startswith(PART) for entry in os.listdir(dirfd)):
        raise Refused('incomplete_write')
    try:
        fd = os.open(MARKER, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dirfd)
    except FileNotFoundError:
        return False
    with os.fdopen(fd, 'rb') as f:
        meta = os.fstat(f.fileno())
        if (not stat.S_ISREG(meta.st_mode) or meta.st_uid != uid or stat.S_IMODE(meta.st_mode) != 0o600
                or meta.st_nlink != 1 or not 0 < meta.st_size <= CAP):
            raise Refused('invalid_record_file')
        data = f.read(CAP + 1)
        if len(data) != meta.st_size:
            raise Refused('invalid_record_file')
        try:
            d = json.loads(data.decode('utf-8'), object_pairs_hook=unique_object)
        except (ValueError, RecursionError):
            raise Refused('invalid_record') from None
        validate(d)
        return True


def held_flock(fdinfo, locked):
    """Linux publishes the locks attached to this exact open file description in fdinfo."""
    for row in fdinfo.splitlines():
        tokens = row.split()
        if (len(tokens) == 9 and tokens[:1] == ['lock:']
                and tokens[2:5] == ['FLOCK', 'ADVISORY', 'WRITE'] and tokens[-2:] == ['0', 'EOF']):
            device = tokens[6].split(':')
            try:
                major, minor, inode = int(device[0], 16), int(device[1], 16), int(device[2])
            except (IndexError, ValueError):
                continue
            if (major, minor, inode) == (os.major(locked.st_dev), os.minor(locked.st_dev), locked.st_ino):
                return True
    return False


def check_lock(lock, fd, uid):
    expected = lock.lstat()
    actual = os.fstat(fd)
    if (not stat.S_ISREG(expected.st_mode) or not stat.S_ISREG(actual.st_mode)
            or stat.S_IMODE(expected.st_mode) != 0o600 or actual.st_uid != uid
            or expected.st_nlink != 1 or (actual.st_dev, actual.st_ino) != (expected.st_dev, expected.st_ino)):
        raise Refused('deploy_lock_identity')
    fdinfo = Path(f'/proc/self/fdinfo/{fd}').read_text(encoding='ascii')
    if not held_flock(fdinfo, actual):
        raise Refused('deploy_lock_not_held')


def source_is_expected(root):
    found = []
    for name in ('.deployed-source-commit', '.deployed-revision'):
        try:
            fd = os.open(root / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except FileNotFoundError:
            continue
        with os.fdopen(fd, 'rb') as f:
            meta = os.fstat(f.fileno())
            if not stat.S_ISREG(meta.st_mode) or not 40 <= meta.st_size <= 42:
                return False
            found.append(f.read(43).strip())
    return bool(found) and all(marker == BASE.encode() for marker in found)


def record(dirfd, uid, payload):
    validate(payload)
    if existing(dirfd, uid):
        raise Refused('already_recorded')
    temporary = PART + secrets.token_hex(8)
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dirfd)
    with os.fdopen(fd, 'wb') as f:
        f.write((json.dumps(payload, sort_keys=True, separators=(',', ':')) + '\n').encode('ascii'))
        f.flush()
        os.fsync(f.fileno())
    try:
        os.link(temporary, MARKER, src_dir_fd=dirfd, dst_dir_fd=dirfd, follow_symlinks=False)
    except FileExistsError:
        raise Refused('already_recorded') from None
    # The final name is immutable to this utility. Both links/cleanup are synced.
    os.fsync(dirfd)
    os.unlink(temporary, dir_fd=dirfd)
    os.fsync(dirfd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest='action', required=True)
    actions.add_parser('status')
    arm = actions.add_parser('record')
    arm.add_argument('--checkpoint-id', required=True)
    arm.add_argument('--candidate', required=True)
    arm.add_argument('--ciphertext-sha256', required=True)
    arm.add_argument('--restore-receipt-sha256', required=True)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if sys.platform != 'linux' or os.geteuid() != 0 or socket.gethostname().partition('.')[0] != 'imbc-dev':
            raise Refused('wrong_host_or_user')
        fd = can_open_state(STATE, 0)
        try:
            if args.action == 'status':
                if existing(fd, 0):
                    print('IMBC_R1_MIGRATION_MARKER=recorded action=keep_closed')
                    return 4
                print('IMBC_R1_MIGRATION_MARKER=absent action=recheck_all_barriers')
                return 3
            check_lock(LOCK, 9, 0)
            if not source_is_expected(SOURCE):
                raise Refused('unexpected_source')
            sync_state_anchor(STATE, fd, 0)
            record(fd, 0, dict(version=1, scope=SCOPE, source=BASE,
                              checkpointId=args.checkpoint_id, candidate=args.candidate,
                              ciphertextSha256=args.ciphertext_sha256, restoreReceiptSha256=args.restore_receipt_sha256,
                              linuxBootId=Path('/proc/sys/kernel/random/boot_id').read_text().strip(),
                              recordedUtc=datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')))
        finally:
            os.close(fd)
    except (OSError, Refused) as error:
        reason = str(error) if isinstance(error, Refused) else 'io_or_permission'
        print(f'IMBC_R1_MIGRATION_MARKER=refused reason={reason} action=keep_closed', file=sys.stderr)
        return 1
    print('IMBC_R1_MIGRATION_MARKER=recorded_and_synced')
    return 0


if __name__ == '__main__':
    sys.exit(main())
