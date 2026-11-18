"""Local rollback-proof tests using only a synthetic source tree and archives."""

import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / 'prove-release1-source-rollback.py'
SPEC = importlib.util.spec_from_file_location('proof', SCRIPT)
PROOF = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PROOF)
OLD = '1' * 40
NEW = '2' * 40
CHECKPOINT = 'e6484718-7876-46b1-afb9-5c160ef46849'
OTHER_ID = '957a168c-2580-4589-83eb-ba7ab73c5e80'
LONG = 'nested/long-' + 'x' * 105
REGULAR = 'nested/Қазақстан  '
BODY = b'\x00synthetic-private-content\xff'
LINK = 'nested/Қазақстан  '


def sha(data):
    return hashlib.sha256(data).hexdigest()


class RollbackProof(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory(prefix='imbc-rollback-proof-fixture-')
        self.addCleanup(holder.cleanup)
        self.root = Path(holder.name).resolve()
        self.source = self.root / 'source'
        self.secure = self.root / 'secure'
        self.restored = self.root / 'restored'
        self.report, self.manifest = self.secure / 'audit.json', self.secure / 'inventory.json'
        self.archive = self.secure / 'recovery-source.tar'
        self.source.mkdir(mode=0o700)
        self.secure.mkdir(mode=0o700)
        directory = self.source / 'nested'
        directory.mkdir(mode=0o750)
        directory.chmod(0o750)
        self.file(REGULAR, BODY, 0o640)
        self.file(LONG, b'', 0o751)
        self.file('not-selected', b'not read from the source')
        (self.source / 'shortcut').symlink_to(LINK)
        self.file('.deployed-source-commit', (OLD + '\n').encode())
        self.paths = ('nested', REGULAR, LONG, 'shortcut')
        self.set_report(self.paths)

    def file(self, name, body=b'example', mode=0o644):
        target = self.source / name
        target.write_bytes(body)
        target.chmod(mode)
        return target

    def set_report(self, paths, **changes):
        rows = [dict(path=path, classification='unresolved_untracked') for path in paths]
        counts = dict.fromkeys(PROOF.AUDIT_KINDS, 0)
        counts['unresolved_untracked'] = len(rows)
        report = dict(version=1, status='classified_preview_only', approved=False, old_sha=OLD, candidate_sha=NEW,
                      baseline_sha256='9' * 64, counts=counts, deletions=rows)
        raw = json.dumps({**report, **changes}, ensure_ascii=True, separators=(',', ':')).encode()
        self.report.write_bytes(raw)
        self.report.chmod(0o600)
        self.report_pin = sha(raw)

    def cli(self, *args):
        return subprocess.run([sys.executable, '-B', '-I', str(SCRIPT), *map(str, args)],
                              capture_output=True, timeout=12)

    def run_capture(self, *, expected_pin=None, output=None, mode='fixture', source=None):
        return self.cli('capture', '--report', self.report, '--report-sha256', expected_pin or self.report_pin,
                        '--source-root', source or self.source, '--source-mode', mode, '--checkpoint-id', CHECKPOINT, '--manifest',
                        output or self.manifest)

    def verify(self, action, *, root=None, checkpoint=CHECKPOINT, checksum=None, mode='fixture',
               archive_hash=None, archive_bytes=None):
        if action == 'verify-archive':
            raw = self.archive.read_bytes()
            target = ('--archive', self.archive, '--archive-sha256', archive_hash or sha(raw),
                      '--archive-bytes', len(raw) if archive_bytes is None else archive_bytes)
        else:
            target = ('--restore-root', root or self.restored)
        return self.cli(action, '--checkpoint-id', checkpoint, '--manifest', self.manifest, '--manifest-sha256',
                        checksum or sha(self.manifest.read_bytes()), '--expected-source-mode', mode, *target)

    def accepted(self, result, state, count=4):
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, b'')
        self.assertEqual(len(result.stdout.splitlines()), 1)
        body = json.loads(result.stdout)
        expected = {'status': state, 'paths': count, 'manifest_sha256': sha(self.manifest.read_bytes()),
                    'source_mode': 'fixture', 'aggregate_only': True, 'quiescence_verified': False, 'approved': False}
        if state == 'verify-archive-compared':
            raw = self.archive.read_bytes()
            expected.update(archive_sha256=sha(raw), archive_bytes=len(raw))
        self.assertEqual(body, expected)
        for private in (str(self.source).encode(), REGULAR.encode(), BODY[1:-1], OLD.encode(), NEW.encode()):
            self.assertNotIn(private, result.stdout)

    def refused(self, result):
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(result.stdout, b'')
        self.assertEqual(result.stderr, b'IMBC_SOURCE_ROLLBACK_PROOF=refused\n')

    def make_archive(self, *, format=tarfile.PAX_FORMAT, missing=None, mutate=None, extra=(), pax_global=None):
        with tarfile.open(self.archive, 'w', format=format, pax_headers=pax_global) as archive:
            archive.add(self.source, arcname='.', recursive=False)
            for path in (*self.paths, 'not-selected'):
                if path == missing:
                    continue
                source = self.source / path
                member = archive.gettarinfo(str(source), arcname='./' + path)
                body = source.read_bytes() if member.isfile() else None
                if mutate:
                    member, body = mutate(path, member, body)
                archive.addfile(member, io.BytesIO(body) if body is not None else None)
            for name, kind, target in extra:
                member = tarfile.TarInfo(name)
                member.type = kind
                member.linkname = target
                archive.addfile(member)
        self.archive.chmod(0o600)

    def test_real_tar_root_relative_paths_and_isolated_numeric_owner_copy(self):
        tar = shutil.which('gtar') or shutil.which('tar')
        if not tar:
            self.skipTest('native tar unavailable')
        version = subprocess.run([tar, '--version'], capture_output=True, check=True, timeout=6).stdout
        tar_format = 'posix' if b'GNU tar' in version else 'pax'
        dialect = [] if b'GNU tar' in version or sys.platform != 'darwin' else ['--no-mac-metadata', '--no-xattrs']
        self.accepted(self.run_capture(), 'manifest-captured')
        self.assertEqual(stat.S_IMODE(self.manifest.stat().st_mode), 0o600)
        recorded = json.loads(self.manifest.read_bytes())
        self.assertEqual((recorded['old_sha'], recorded['candidate_sha'], recorded['checkpoint_id'],
                          recorded['report_sha256'], recorded['source_mode']),
                         (OLD, NEW, CHECKPOINT, self.report_pin, 'fixture'))
        self.assertEqual({row['path'] for row in recorded['paths']}, set(self.paths))
        self.assertNotIn(BODY[1:-1], self.manifest.read_bytes())
        subprocess.run([tar, '--format=' + tar_format, '--numeric-owner', *dialect, '-C', self.source, '-cpf',
                        self.archive, '.'],
                       capture_output=True, check=True, timeout=12)
        self.archive.chmod(0o600)
        self.accepted(self.verify('verify-archive'), 'verify-archive-compared')
        # Only this known synthetic archive is extracted in the test. The proof tool never extracts.
        self.restored.mkdir()
        subprocess.run([tar, '-xpf', self.archive, '-C', self.restored], capture_output=True, check=True, timeout=12)
        self.accepted(self.verify('verify-restored'), 'verify-restored-compared')

    def test_gnu_long_and_pax_paths_are_followed_with_no_extraction(self):
        self.accepted(self.run_capture(), 'manifest-captured')
        for format in (tarfile.GNU_FORMAT, tarfile.PAX_FORMAT):
            with self.subTest(format=format):
                self.make_archive(format=format)
                self.accepted(self.verify('verify-archive'), 'verify-archive-compared')
        self.assertFalse(self.restored.exists())

    def test_archive_omission_swapped_kind_exact_hash_mode_owner_and_link(self):
        self.accepted(self.run_capture(), 'manifest-captured')
        self.make_archive(missing=REGULAR)
        self.refused(self.verify('verify-archive'))
        for change in ('kind', 'hash', 'mode', 'uid', 'target'):
            def mutation(path, member, body):
                if path == REGULAR:
                    if change == 'kind':
                        member.type, member.size, body = tarfile.DIRTYPE, 0, None
                    if change == 'hash':
                        body = b'X' + body[1:]
                    if change == 'mode':
                        member.mode = 0o644
                    if change == 'uid':
                        member.uid = 0 if member.uid else 1
                if path == 'shortcut' and change == 'target':
                    member.linkname = 'not-selected'
                return member, body
            with self.subTest(change=change):
                self.make_archive(mutate=mutation)
                self.refused(self.verify('verify-archive'))

    def test_archive_rejects_duplicate_unsafe_special_hardlink_and_extra_messages(self):
        self.accepted(self.run_capture(), 'manifest-captured')
        for extra in (
            ('nested', tarfile.DIRTYPE, ''), ('../outside', tarfile.REGTYPE, ''),
            ('/absolute', tarfile.REGTYPE, ''), ('unknown', tarfile.FIFOTYPE, ''),
            ('unknown', tarfile.LNKTYPE, REGULAR), ('unknown', tarfile.SYMTYPE, '../outside'),
            ('shortcut/descendant', tarfile.REGTYPE, ''),
        ):
            with self.subTest(extra=extra):
                self.make_archive(extra=[extra])
                self.refused(self.verify('verify-archive'))
        self.make_archive()
        original = self.archive.read_bytes()
        for invalid in (original + original, original[:-1], original + b'X' + bytes(511)):
            self.archive.write_bytes(invalid)
            self.refused(self.verify('verify-archive'))

    def test_archive_digest_includes_unselected_data_and_exact_framing(self):
        self.accepted(self.run_capture(), 'manifest-captured')
        self.make_archive()
        original = self.archive.read_bytes()
        self.refused(self.verify('verify-archive', archive_hash='f' * 64))
        self.refused(self.verify('verify-archive', archive_bytes=len(original) + 512))
        self.refused(self.verify('verify-archive', archive_bytes='0' + str(len(original))))
        self.refused(self.verify('verify-archive', mode='live'))
        for changed in (original.replace(b'not read from the source', b'xxx read from the source', 1),
                        original + bytes(512)):
            self.assertNotEqual(changed, original)
            self.archive.write_bytes(changed)
            self.refused(self.verify('verify-archive', archive_hash=sha(original)))
            # Member proof itself still passes. Rejection above proves the independent whole-part pin.
            self.accepted(self.verify('verify-archive'), 'verify-archive-compared')

    def test_tar_header_mtime_must_be_numeric_even_with_correct_checksum_and_whole_pin(self):
        self.accepted(self.run_capture(), 'manifest-captured')
        self.make_archive(format=tarfile.GNU_FORMAT)
        original = self.archive.read_bytes()
        for numeric in (b'notnumeric!\0', b'12345678901\0'):
            with self.subTest(numeric=numeric):
                header = bytearray(original[:512])
                header[136:148] = numeric
                header[148:156] = b' ' * 8
                header[148:156] = f'{sum(header):06o}\0 '.encode('ascii')
                self.archive.write_bytes(header + original[512:])
                self.refused(self.verify('verify-archive'))

    def test_pax_times_require_bounded_signed_decimal_in_both_extension_types(self):
        self.accepted(self.run_capture(), 'manifest-captured')

        def with_local(fields):
            def mutate(path, member, body):
                if path == REGULAR:
                    member.pax_headers.update(fields)
                return member, body
            return mutate

        self.make_archive(pax_global={'ctime': '1701684310.123456789'},
                          mutate=with_local({'mtime': '-0.012345678', 'atime': '1234', 'ctime': '0'}))
        self.accepted(self.verify('verify-archive'), 'verify-archive-compared')
        for field, malformed in (('mtime', 'nonnumeric'), ('mtime', '1.'), ('atime', '1e9'), ('atime', '+1234'),
                                 ('atime', '9223372036854775808'), ('ctime', '-9223372036854775808.1'),
                                 ('ctime', '1000.' + '9' * 19)):
            for global_header in (False, True):
                with self.subTest(field=field, value=malformed, global_header=global_header):
                    value = {field: malformed}
                    if global_header:
                        self.make_archive(pax_global=value)
                    else:
                        self.make_archive(mutate=with_local(value))
                    # Valid tar length, checksums and whole-part pin do not excuse malformed PAX metadata.
                    self.refused(self.verify('verify-archive'))

    def test_live_capture_requires_serving_path_and_recent_audit_root_identity(self):
        self.refused(self.run_capture(mode='live'))
        saved = self.source.stat()
        live = dict(version=2, serving_root=str(self.source), serving_root_device=saved.st_dev,
                    serving_root_inode=saved.st_ino)
        args = SimpleNamespace(source_root=str(self.source), manifest=str(self.manifest), report=str(self.report),
                               checkpoint_id=CHECKPOINT, source_mode='live')
        with patch.object(PROOF, 'APP', os.fsencode(self.source)):
            for report in ({}, {**live, 'serving_root': '/different'}, {**live, 'serving_root_inode': saved.st_ino + 1},
                           {**live, 'serving_root_device': saved.st_dev + 1}, {**live, 'serving_root_inode': True}):
                self.set_report(self.paths, **report)
                args.report_sha256 = self.report_pin
                with self.assertRaises(PROOF.Refused):
                    PROOF.capture(args)
                self.assertFalse(self.manifest.exists())
            self.set_report(self.paths, **live)
            args.report_sha256 = self.report_pin
            args.source_mode = 'fixture'
            with self.assertRaises(PROOF.Refused):
                PROOF.capture(args)
            args.source_mode = 'live'
            paths, checksum = PROOF.capture(args)
            self.assertEqual((paths, checksum), (4, sha(self.manifest.read_bytes())))
        self.assertEqual(json.loads(self.manifest.read_bytes())['source_mode'], 'live')
        shutil.copytree(self.source, self.restored, symlinks=True)
        self.refused(self.verify('verify-restored'))
        result = self.verify('verify-restored', mode='live')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(json.loads(result.stdout)['aggregate_only'])

    def test_manifest_size_is_enforced_during_capture(self):
        target = '/'.join(['x' * 145] * 4)
        self.set_report(['00', '01', '02', '03'])
        for index in range(4):
            (self.source / f'{index:02}').symlink_to(target)
        args = SimpleNamespace(source_root=str(self.source), report=str(self.report), manifest=str(self.manifest),
                               checkpoint_id=CHECKPOINT, report_sha256=self.report_pin, source_mode='fixture')
        with patch.object(PROOF, 'MAX_MANIFEST', 1100), patch.object(PROOF, 'inspect_entry',
                                                                  wraps=PROOF.inspect_entry) as inspect:
            with self.assertRaises(PROOF.Refused):
                PROOF.capture(args)
            self.assertEqual(inspect.call_count, 2)
        self.assertFalse(self.manifest.exists())

    def test_tar_inventory_has_bounded_total_path_bytes_and_exact_nonroot_count(self):
        self.accepted(self.run_capture(), 'manifest-captured')
        self.make_archive()
        raw = self.archive.read_bytes()
        args = SimpleNamespace(archive=str(self.archive), archive_sha256=sha(raw), archive_bytes=str(len(raw)),
                               manifest=str(self.manifest), manifest_sha256=sha(self.manifest.read_bytes()),
                               checkpoint_id=CHECKPOINT, expected_source_mode='fixture')
        paths = sum(len(path.encode('utf-8')) for path in (*self.paths, 'not-selected'))
        with patch.object(PROOF, 'MAX_RECORDS', 5), patch.object(PROOF, 'MAX_TAR_PATH_BYTES', paths):
            # Five nonroot members plus one explicit root directory is valid.
            self.assertEqual(PROOF.archive(args)[2:], (sha(raw), len(raw)))
        with patch.object(PROOF, 'MAX_RECORDS', 4):
            with self.assertRaises(PROOF.Refused):
                PROOF.archive(args)
        with patch.object(PROOF, 'MAX_TAR_PATH_BYTES', paths - 1):
            with self.assertRaises(PROOF.Refused):
                PROOF.archive(args)

    def test_capture_refuses_unsupported_inputs_and_never_overwrites_manifests(self):
        self.refused(self.run_capture(expected_pin='f' * 64))
        for paths, extra in (
            ((*self.paths, REGULAR), {}), (('../outside',), {}), (('/absolute',), {}),
            (self.paths, {'approved': True}), (self.paths, {'candidate_sha': OLD}),
            (self.paths, {'counts': dict.fromkeys(PROOF.AUDIT_KINDS, 0)}),
        ):
            self.set_report(paths, **extra)
            self.refused(self.run_capture())
            self.assertFalse(self.manifest.exists())
        self.set_report(self.paths)
        self.report.chmod(0o644)
        self.refused(self.run_capture())
        self.report.chmod(0o600)
        self.refused(self.run_capture(output=self.source / 'must-not-exist'))
        self.assertFalse((self.source / 'must-not-exist').exists())
        self.file('.deployed-revision', (NEW + '\n').encode())
        self.refused(self.run_capture())
        (self.source / '.deployed-revision').unlink()
        self.accepted(self.run_capture(), 'manifest-captured')
        prior = self.manifest.read_bytes()
        self.refused(self.run_capture())
        self.assertEqual(self.manifest.read_bytes(), prior)
        self.assertEqual(set(self.secure.iterdir()), {self.report, self.manifest})

    def test_capture_refuses_hardlink_special_and_unsafe_symlink(self):
        os.link(self.source / REGULAR, self.source / 'same-inode')
        self.refused(self.run_capture())
        (self.source / 'same-inode').unlink()
        os.mkfifo(self.source / 'pipe')
        self.set_report((*self.paths, 'pipe'))
        self.refused(self.run_capture())
        self.set_report(self.paths)
        (self.source / 'shortcut').unlink()
        (self.source / 'shortcut').symlink_to('../outside')
        self.refused(self.run_capture())
        self.assertFalse(self.manifest.exists())

    def test_restore_requires_exact_manifest_id_digest_and_never_reads_live_or_source(self):
        self.accepted(self.run_capture(), 'manifest-captured')
        shutil.copytree(self.source, self.restored, symlinks=True)
        self.accepted(self.verify('verify-restored'), 'verify-restored-compared')
        self.refused(self.verify('verify-restored', checkpoint=OTHER_ID))
        self.refused(self.verify('verify-restored', checksum='a' * 64))
        self.refused(self.verify('verify-restored', mode='live'))
        self.refused(self.verify('verify-restored', root=self.source))
        self.refused(self.verify('verify-restored', root='/home/imbc/imbc-platform'))
        self.refused(self.verify('verify-restored', root='/home/imbc'))
        alias = self.root / 'alias'
        alias.symlink_to(self.restored)
        self.refused(self.verify('verify-restored', root=alias))
        (self.restored / 'shortcut').unlink()
        (self.restored / 'shortcut').symlink_to('not-selected')
        self.refused(self.verify('verify-restored'))

    def test_race_during_capture_prevents_manifest_publication(self):
        original = PROOF.sha_stream
        changed = False
        def replace(stream, size):
            nonlocal changed
            result = original(stream, size)
            if size and not changed:
                changed = True
                path = self.source / REGULAR
                path.rename(path.with_name('private-old'))
                self.file(REGULAR, BODY, 0o640)
            return result
        args = SimpleNamespace(source_root=str(self.source), report=str(self.report), manifest=str(self.manifest),
                               checkpoint_id=CHECKPOINT, report_sha256=self.report_pin, source_mode='fixture')
        with patch.object(PROOF, 'sha_stream', side_effect=replace):
            with self.assertRaises(PROOF.Refused):
                PROOF.capture(args)
        self.assertTrue(changed)
        self.assertFalse(self.manifest.exists())


if __name__ == '__main__':
    unittest.main()
