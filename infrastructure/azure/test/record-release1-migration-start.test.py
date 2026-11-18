#!/usr/bin/env python3
"""Filesystem and descriptor tests for the Azure R1 stop marker; no live VM paths."""

import fcntl
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / 'record-release1-migration-start.py'
SPEC = importlib.util.spec_from_file_location('marker', SCRIPT)
marker = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(marker)


class MarkerTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory(prefix='imbc-r1-marker-test-')
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.directory = self.root / 'marker-state'
        self.directory.mkdir(mode=0o700)
        self.uid = os.getuid()
        self.fd = marker.can_open_state(self.directory, self.uid)
        self.addCleanup(os.close, self.fd)

    def payload(self):
        return dict(version=1, scope=marker.SCOPE, source=marker.BASE,
                    checkpointId='c35fa264-c7ac-11e9-9aac-ab614f439922', candidate='b'*40,
                    ciphertextSha256='d'*64, restoreReceiptSha256='a'*64,
                    linuxBootId='0e349668-25ae-4b62-93a5-b82ee09edf5b', recordedUtc='2026-11-18T14:00:01Z')

    def test_record_never_overwrites_first_migration_start(self):
        original = self.payload()
        self.assertFalse(marker.existing(self.fd, self.uid))
        marker.record(self.fd, self.uid, original)
        self.assertTrue(marker.existing(self.fd, self.uid))
        receipt = self.directory / marker.MARKER
        self.assertEqual(json.loads(receipt.read_bytes()), original)
        self.assertEqual(receipt.stat().st_mode & 0o777, 0o600)
        self.assertEqual(receipt.stat().st_nlink, 1)
        self.assertEqual(list(self.directory.iterdir()), [receipt])
        with self.assertRaisesRegex(marker.Refused, 'already_recorded'):
            marker.record(self.fd, self.uid, {**original, 'candidate': 'c'*40})
        self.assertEqual(json.loads(receipt.read_bytes()), original)

    def test_interrupted_publish_is_not_a_clean_absence(self):
        with patch.object(marker.os, 'link', side_effect=OSError('simulated interrupted publish')):
            with self.assertRaises(OSError):
                marker.record(self.fd, self.uid, self.payload())
        self.assertFalse((self.directory / marker.MARKER).exists())
        with self.assertRaisesRegex(marker.Refused, 'incomplete_write'):
            marker.existing(self.fd, self.uid)
        with self.assertRaisesRegex(marker.Refused, 'incomplete_write'):
            marker.record(self.fd, self.uid, self.payload())

    def test_interrupted_directory_fsync_does_not_allow_retry(self):
        fsync = os.fsync

        def fail_directory(fd):
            if fd == self.fd:
                raise OSError('simulated interrupted directory sync')
            fsync(fd)

        with patch.object(marker.os, 'fsync', side_effect=fail_directory):
            with self.assertRaises(OSError):
                marker.record(self.fd, self.uid, self.payload())
        self.assertTrue((self.directory / marker.MARKER).exists())
        with self.assertRaisesRegex(marker.Refused, 'incomplete_write'):
            marker.existing(self.fd, self.uid)

    def test_sync_parent_binds_the_state_directory_identity(self):
        marker.sync_state_anchor(self.directory, self.fd, self.uid)
        self.directory.rename(self.root / 'displaced')
        self.directory.mkdir(mode=0o700)
        with self.assertRaisesRegex(marker.Refused, 'state_directory_identity'):
            marker.sync_state_anchor(self.directory, self.fd, self.uid)

    def test_reject_insecure_state_and_marker_paths(self):
        self.directory.chmod(0o750)
        with self.assertRaisesRegex(marker.Refused, 'invalid_state_directory'):
            marker.can_open_state(self.directory, self.uid)
        self.directory.chmod(0o700)
        alias = self.root / 'alias'
        alias.symlink_to(self.directory, target_is_directory=True)
        with self.assertRaises(OSError):
            marker.can_open_state(alias, self.uid)
        file = self.directory / marker.MARKER
        file.symlink_to(self.root / 'another')
        with self.assertRaises(OSError):
            marker.existing(self.fd, self.uid)
        file.unlink()
        file.write_text(json.dumps(self.payload()))
        file.chmod(0o640)
        with self.assertRaisesRegex(marker.Refused, 'invalid_record_file'):
            marker.existing(self.fd, self.uid)

    def test_invalid_duplicate_or_truncated_marker_refused(self):
        file = self.directory / marker.MARKER
        for raw in ('{"version":1, "version":1}', '{"version":1', '[]'):
            with self.subTest(raw=raw):
                file.write_text(raw)
                file.chmod(0o600)
                with self.assertRaisesRegex(marker.Refused, 'invalid_record'):
                    marker.existing(self.fd, self.uid)
        with self.assertRaisesRegex(marker.Refused, 'invalid_record'):
            marker.record(self.fd, self.uid, {**self.payload(), 'recordedUtc': '2026-02-30T21:00:00Z'})

    def test_flock_snapshot_must_bind_inode_device_and_exclusive_scope(self):
        file = self.root / 'dep.lock'
        file.touch(mode=0o600)
        info = file.stat()
        bind = f'{os.major(info.st_dev):02x}:{os.minor(info.st_dev):02x}:{info.st_ino}'
        test = f'pos:\t0\nlock:\t1: FLOCK ADVISORY WRITE -1 {bind} 0 EOF\n'
        self.assertTrue(marker.held_flock(test, info))
        for wrong in (test.replace('WRITE', 'READ'), test.replace('FLOCK', 'POSIX'),
                      test.replace('0 EOF', '1 EOF'), test.replace(bind, '01:02:03')):
            self.assertFalse(marker.held_flock(wrong, info))

    def test_live_marker_must_match_every_existing_source(self):
        self.assertFalse(marker.source_is_expected(self.root))
        self.root.joinpath('.deployed-revision').write_text(marker.BASE + '\n')
        self.assertTrue(marker.source_is_expected(self.root))
        fallback = self.root / '.deployed-source-commit'
        fallback.write_text('f'*40)
        self.assertFalse(marker.source_is_expected(self.root))
        fallback.unlink()
        fallback.symlink_to(self.root / '.deployed-revision')
        with self.assertRaises(OSError):
            marker.source_is_expected(self.root)

    @unittest.skipUnless(sys.platform == 'linux', 'Linux proc fdinfo only')
    def test_linux_open_description_lock_not_a_lock_on_some_other_fd(self):
        lock = self.root / 'dep.lock'
        with lock.open('a+b') as owned, lock.open('a+b') as same_inode:
            lock.chmod(0o600)
            with self.assertRaisesRegex(marker.Refused, 'deploy_lock_not_held'):
                marker.check_lock(lock, owned.fileno(), self.uid)
            fcntl.flock(owned, fcntl.LOCK_SH | fcntl.LOCK_NB)
            with self.assertRaisesRegex(marker.Refused, 'deploy_lock_not_held'):
                marker.check_lock(lock, owned.fileno(), self.uid)
            fcntl.flock(owned, fcntl.LOCK_EX | fcntl.LOCK_NB)
            marker.check_lock(lock, owned.fileno(), self.uid)
            with self.assertRaisesRegex(marker.Refused, 'deploy_lock_not_held'):
                marker.check_lock(lock, same_inode.fileno(), self.uid)

    @unittest.skipUnless(sys.platform == 'linux' and shutil.which('flock'), 'Linux and util-linux flock only')
    def test_linux_shell_and_python_share_locked_descriptor_nine(self):
        lock = self.root / 'deploy.lock'
        code = ('import importlib.util, os, sys; from pathlib import Path; '
                's = importlib.util.spec_from_file_location("marker", sys.argv[2]); '
                'm = importlib.util.module_from_spec(s); s.loader.exec_module(m); '
                'm.check_lock(Path(sys.argv[1]), 9, os.geteuid())')
        shell = 'set -eu\numask 077\nexec 9>>"$1"\nflock -n 9\nexec "$2" -B -c "$3" "$1" "$4"'
        proof = subprocess.run(['bash', '-c', shell, 'fixture', str(lock), sys.executable, code, str(SCRIPT)],
                               capture_output=True, timeout=10, text=True)
        self.assertEqual(proof.returncode, 0, proof.stderr)


if __name__ == '__main__':
    unittest.main()
