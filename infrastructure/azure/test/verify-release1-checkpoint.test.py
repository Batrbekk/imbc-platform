#!/usr/bin/env python3
"""Offline envelope checks; generate only synthetic payloads and GnuPG keys."""

import hashlib
import importlib.util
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
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parent.parent / "verify-release1-checkpoint.py"
RECEIVER = SCRIPT.with_name("materialize-release1-checkpoint.py")
SPEC = importlib.util.spec_from_file_location("verify_checkpoint", SCRIPT)
CHECKPOINT = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECKPOINT)

ID = "879922cf-926e-4de8-8c71-31d847caae20"
T0 = "2026-11-18T20:11:00Z"
PRIVATE = "private-synthetic-sentinel"
BLOCK = 512


def digest(data):
    return hashlib.sha256(data).hexdigest()


def archive(members):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w", format=tarfile.USTAR_FORMAT) as tar:
        for name, entry in members:
            if isinstance(entry, tarfile.TarInfo):
                tar.addfile(entry)
            else:
                header = tarfile.TarInfo(name)
                header.mode = 0o600
                header.size = len(entry)
                tar.addfile(header, io.BytesIO(entry))
    return output.getvalue()


def fixture():
    payloads = {
        "app.dump": b"PGDMP synthetic app" * 73311,  # Crosses the verifier's streaming chunk boundary.
        "keycloak.dump": b"PGDMP synthetic keycloak",
        "globals.sql": f"-- {PRIVATE}\nCREATE ROLE synthetic;\n".encode(),
        "rustfs.tar": archive([("private/synthetic.bin", b"abc\x00"), (".rustfs.sys/synthetic", b"v1")]),
        "checkpoint-evidence.json": b'{"synthetic_fence_observation":true}',
        "recovery-config.tar": archive([(".env", PRIVATE.encode()), ("relay.conf", b"relay=synthetic\n")]),
        "recovery-source.tar": archive([("compose.yaml", b"services: {}\n")]),
        "image-evidence.json": b'{"synthetic_digest_record":true}',
    }
    manifest = {
        "version": 1, "checkpoint_id": ID, "t0": T0,
        "source": {
            "vm": "imbc-dev", "compose_project": "imbc", "boot_id": "5780237c-83bb-4ccf-841f-8950afd982ee",
            "revision": "a" * 40, "postgres_system_id": "7265426621141274341",
            "live_source_sha256": "b" * 64, "postgres_container_id": "c" * 64,
            "postgres_volume_sha256": "d" * 64, "rustfs_container_id": "e" * 64, "rustfs_volume_sha256": "f" * 64,
        },
        "recovery": {"image_archive": False, "edge_config": False, "mailpit": False},
        "parts": [{"name": name, "bytes": len(data), "sha256": digest(data)} for name, data in payloads.items()],
    }
    return manifest, list(payloads.items())


def pins(manifest_bytes, checkpoint_id=ID, t0=T0):
    return checkpoint_id, t0, digest(manifest_bytes)


def bundled(manifest, members):
    payload = manifest if isinstance(manifest, bytes) else json.dumps(manifest).encode()
    return archive([("manifest.json", payload), *members]), payload


def cli_pins(manifest_bytes, checkpoint_id=ID, t0=T0):
    return [
        sys.executable, "-B", str(SCRIPT), "--checkpoint-id", checkpoint_id, "--t0", t0,
        "--manifest-sha256", digest(manifest_bytes),
    ]


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.manifest, self.members = fixture()

    def accept(self, source, manifest_bytes):
        self.assertEqual(len(self.members), CHECKPOINT.verify_archive(io.BytesIO(source), *pins(manifest_bytes)))

    def reject(self, source, manifest_bytes, reason):
        with self.assertRaisesRegex(CHECKPOINT.Refused, f"^{reason}$"):
            CHECKPOINT.verify_archive(io.BytesIO(source), *pins(manifest_bytes))

    def test_synthetic_full_checkpoint_and_empty_padding(self):
        body, manifest_bytes = bundled(self.manifest, self.members)
        self.accept(body, manifest_bytes)
        end = 2 * BLOCK + sum(BLOCK + len(data) + (-len(data) % BLOCK)
                              for _, data in [("manifest.json", manifest_bytes), *self.members])
        self.accept(body[:end], manifest_bytes)

    @unittest.skipUnless(shutil.which("gtar") or shutil.which("tar"), "tar not installed")
    def test_real_tar_for_every_blocking_record_position(self):
        tar = shutil.which("gtar") or shutil.which("tar")
        residues = set()
        with tempfile.TemporaryDirectory(prefix="imbc-checkpoint-tar-") as tmp:
            root = Path(tmp)
            for blocks in range(1, 21):
                name = self.members[-1][0]
                payload = b"i" * (BLOCK * blocks)
                self.members[-1] = (name, payload)
                self.manifest["parts"][-1] = {"name": name, "bytes": len(payload), "sha256": digest(payload)}
                raw = json.dumps(self.manifest).encode()
                members = [("manifest.json", raw), *self.members]
                occupied = sum(1 + (len(data) + BLOCK - 1) // BLOCK for _, data in members)
                residues.add(occupied % 20)
                for member, data in members:
                    (root / member).write_bytes(data)
                produced = subprocess.run(
                    [tar, "--format=ustar", "--blocking-factor=20", "--create", "--file=-",
                     f"--directory={root}", "--", *(member for member, _ in members)],
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, timeout=10,
                ).stdout
                self.accept(produced, raw)
                if occupied % 20 == 19:
                    # GNU tar writes 21 zero blocks here; BSD variants may use less blocking padding.
                    exact_gnu_length = (occupied + 21) * BLOCK
                    self.accept(produced[:occupied * BLOCK].ljust(exact_gnu_length, b"\0"), raw)
        self.assertEqual(residues, set(range(20)))

    def test_explicit_optional_members(self):
        for key, name in CHECKPOINT.OPTIONAL.items():
            sample = archive([("synthetic", b"data")])
            self.manifest["recovery"][key] = True
            self.manifest["parts"].append({"name": name, "bytes": len(sample), "sha256": digest(sample)})
            self.members.append((name, sample))
        body, manifest_bytes = bundled(self.manifest, self.members)
        self.accept(body, manifest_bytes)

    def test_receipt_pins_and_stdin_scope(self):
        body, manifest_bytes = bundled(self.manifest, self.members)
        verified = subprocess.run(cli_pins(manifest_bytes), input=body, capture_output=True, check=True)
        self.assertEqual(verified.stdout, b"IMBC_CHECKPOINT_ENVELOPE=verified mode=plaintext_stream_only parts=8\n")
        self.assertEqual(verified.stderr, b"")
        for args, error in [
            (cli_pins(manifest_bytes, "979922cf-926e-4de8-8c71-31d847caae20"), "checkpoint_pin_mismatch"),
            (cli_pins(manifest_bytes, t0="2026-11-18T20:11:01Z"), "checkpoint_pin_mismatch"),
            (cli_pins(b"another exact manifest"), "manifest_pin_mismatch"),
        ]:
            with self.subTest(err=error):
                refused = subprocess.run(args, input=body, capture_output=True)
                self.assertEqual(refused.returncode, 1)
                self.assertEqual(refused.stdout, b"")
                self.assertEqual(refused.stderr, f"IMBC_CHECKPOINT_ENVELOPE=refused reason={error}\n".encode())

    def test_stdin_refuses_encrypted_mode_pins(self):
        body, manifest_bytes = bundled(self.manifest, self.members)
        for option, value in [("--ciphertext-bytes", "123"), ("--ciphertext-sha256", "a" * 64),
                              ("--recipient-primary-fingerprint", "a" * 40)]:
            with self.subTest(option=option):
                refused = subprocess.run([*cli_pins(manifest_bytes), option, value], input=body,
                                         capture_output=True, timeout=10)
                self.assertEqual(refused.returncode, 1)
                self.assertEqual(refused.stdout, b"")
                self.assertEqual(refused.stderr, b"IMBC_CHECKPOINT_ENVELOPE=refused reason=incomplete_ciphertext_mode\n")

    def test_payload_swap_wrong_length_and_changed_byte(self):
        for lst, reason in [
            ([self.members[1], self.members[0], *self.members[2:]], "invalid_tar_member"),
            ([("app.dump", b"shorter"), *self.members[1:]], "part_size_mismatch"),
            ([("app.dump", b"X" + self.members[0][1][1:]), *self.members[1:]], "part_digest_mismatch"),
        ]:
            with self.subTest(reason=reason):
                self.reject(*bundled(self.manifest, lst), reason)

    def test_undeclared_extra_traversal_duplicate_and_missing(self):
        for name, payload in [
            ("rustfs.tar", b"duplicate"),
            ("immutable-images.tar", b"undeclared optional part"),
            ("../../escaped", PRIVATE.encode()),
        ]:
            with self.subTest(name=name):
                self.reject(*bundled(self.manifest, [*self.members, (name, payload)]), "missing_tar_end")
        self.reject(*bundled(self.manifest, self.members[:-1]), "invalid_tar_member")

    def test_links_and_pax_entries_refused(self):
        for kind in (tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.XHDTYPE, tarfile.DIRTYPE):
            item = tarfile.TarInfo("app.dump")
            item.type = kind
            if kind in (tarfile.SYMTYPE, tarfile.LNKTYPE):
                item.linkname = PRIVATE
            with self.subTest(kind=kind):
                self.reject(*bundled(self.manifest, [("app.dump", item), *self.members[1:]]), "invalid_tar_member")

    def test_tail_and_truncation_controls(self):
        body, manifest_bytes = bundled(self.manifest, self.members)
        bad_header = bytearray(body)
        bad_header[108] ^= 1
        bad_pad = bytearray(body)
        bad_pad[BLOCK + len(manifest_bytes)] = 77
        for artifact, reason in [
            (body[:len(body) // 2], "truncated_archive"),
            (body + b"\0", "invalid_tar_end"),
            (body + b"\0" * 10240, "invalid_tar_end"),
            (body + body, "invalid_tar_end"),
            (bad_header, "invalid_tar_checksum"),
            (bad_pad, "invalid_tar_padding"),
        ]:
            with self.subTest(reason=reason):
                self.reject(artifact, manifest_bytes, reason)

    def test_non_octal_metadata_and_nonzero_device_fields(self):
        body, raw = bundled(self.manifest, self.members)
        for start, end, replacement, reason in [
            (100, 108, b"00008", "invalid_tar_number"),
            (108, 116, b"root", "invalid_tar_number"),
            (116, 124, b"\x80", "invalid_tar_number"),
            (136, 148, b"-1", "invalid_tar_number"),
            (329, 337, b"0000001", "invalid_tar_device"),
            (337, 345, b"0000001", "invalid_tar_device"),
        ]:
            with self.subTest(field_start=start):
                header = bytearray(body[:BLOCK])
                header[start:end] = replacement.ljust(end - start, b"\0")
                header[148:156] = b" " * 8
                header[148:156] = f"{sum(header):06o}\0 ".encode("ascii")
                self.reject(header + body[BLOCK:], raw, reason)

    def test_manifest_validation_and_limits(self):
        cases = [
            ("top_level_extra", "invalid_manifest_fields"),
            ("invalid_canonical_source", "invalid_source_binding"),
            ("false_recovery_flag", "invalid_recovery_fields"),
            ("missing_declared_archive", "invalid_part_inventory"),
            ("duplicate_manifest_member", "invalid_part_inventory"),
            ("bool_size", "invalid_part_size"),
            ("too_big_part", "invalid_part_size"),
            ("too_big_total", "payload_limit_exceeded"),
        ]
        for case, reason in cases:
            manifest, members = fixture()
            if case == "top_level_extra":
                manifest[PRIVATE] = True
            elif case == "invalid_canonical_source":
                manifest["source"]["vm"] = PRIVATE
            elif case == "false_recovery_flag":
                manifest["recovery"]["edge_config"] = 0
            elif case == "missing_declared_archive":
                manifest["recovery"]["image_archive"] = True
            elif case == "duplicate_manifest_member":
                manifest["parts"][1]["name"] = manifest["parts"][0]["name"]
            elif case == "bool_size":
                manifest["parts"][0]["bytes"] = True
            elif case == "too_big_part":
                manifest["parts"][0]["bytes"] = CHECKPOINT.MAX_PART + 1
            elif case == "too_big_total":
                for part in manifest["parts"]:
                    part["bytes"] = CHECKPOINT.MAX_PART
            with self.subTest(case=case):
                self.reject(*bundled(manifest, members), reason)
        duplicate_json = json.dumps(self.manifest).replace('"version": 1', '"version": 1, "version": 1').encode()
        self.reject(*bundled(duplicate_json, self.members), "duplicate_manifest_field")
        self.reject(*bundled(b"x" * (CHECKPOINT.MAX_MANIFEST + 1), self.members), "invalid_manifest_size")


class CiphertextTransferTests(unittest.TestCase):
    def test_partial_kernel_writes_make_one_exact_stream(self):
        body = b"synthetic buffered input"
        transfer = CHECKPOINT.CiphertextTransfer(len(body), digest(body))
        reader, writer = os.pipe()
        write = os.write
        with os.fdopen(reader, "rb") as output:
            with patch.object(os, "write", side_effect=lambda fd, data: write(fd, data[:3])):
                transfer.write(io.BytesIO(body), os.fdopen(writer, "wb"))
            self.assertEqual(output.read(), body)
        transfer.check()

    def test_premature_or_excess_source_bytes_and_broken_pipe_are_never_verified(self):
        body = b"exact"
        for producer in (b"tiny", b"exact with a tail"):
            with self.subTest(size=len(producer)):
                reader, writer = os.pipe()
                transfer = CHECKPOINT.CiphertextTransfer(len(body), digest(body))
                with os.fdopen(reader, "rb"):
                    transfer.write(io.BytesIO(producer), os.fdopen(writer, "wb"))
                with self.assertRaisesRegex(CHECKPOINT.Refused, "^ciphertext_size_mismatch$"):
                    transfer.check()
        reader, writer = os.pipe()
        os.close(reader)
        transfer = CHECKPOINT.CiphertextTransfer(len(body), digest(body))
        transfer.write(io.BytesIO(body), os.fdopen(writer, "wb"))
        with self.assertRaisesRegex(CHECKPOINT.Refused, "^ciphertext_input_not_verified$"):
            transfer.check()


class GpgStatusTests(unittest.TestCase):
    def test_malformed_recipient_status_cannot_verify_otherwise_valid_mdc(self):
        primary = b"A" * 40
        key = b"B" * 40
        remainder = (b"[GNUPG:] DECRYPTION_KEY " + key + b" " + primary + b" u\n"
                     b"[GNUPG:] BEGIN_DECRYPTION\n"
                     b"[GNUPG:] DECRYPTION_INFO 2 9 0\n"
                     b"[GNUPG:] DECRYPTION_OKAY\n"
                     b"[GNUPG:] GOODMDC\n"
                     b"[GNUPG:] END_DECRYPTION\n")
        status = CHECKPOINT.GpgStatus()
        status.read(io.BytesIO(b"[GNUPG:] ENC_TO 1234567890ABCDEF 1 0\n" + remainder))
        status.check(0, primary)
        for enc_to in (b"1234 1 0", b"1234567890ABCDEF 0 0", b"1234567890ABCDEF 1 invalid"):
            status = CHECKPOINT.GpgStatus()
            status.read(io.BytesIO(b"[GNUPG:] ENC_TO " + enc_to + b"\n" + remainder))
            with self.assertRaisesRegex(CHECKPOINT.Refused, "^ciphertext_recipient_not_verified$"):
                status.check(0, primary)


class PublicationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        receiver_spec = importlib.util.spec_from_file_location("checkpoint_receiver", RECEIVER)
        cls.receiver = importlib.util.module_from_spec(receiver_spec)
        receiver_spec.loader.exec_module(cls.receiver)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix=".imbc-publication-test-", dir=Path.home().resolve())
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.target = self.root / ("checkpoint-" + ID)

    def test_late_empty_destination_is_never_replaced(self):
        with self.assertRaisesRegex(self.receiver.Refused, "^receiver_destination_exists$"):
            with self.receiver.materialize(self.root, ID) as sink:
                sink.create("app.dump", 1, digest(b"a")).write(b"a")
                self.target.mkdir(mode=0o700)
                original = self.target.stat()
                sink.publish()
        self.assertTrue(os.path.samestat(original, self.target.stat()))
        self.assertEqual(list(self.root.iterdir()), [self.target])
        self.assertEqual(list(self.target.iterdir()), [])

    def test_changed_output_bytes_or_new_hardlink_refuse_commit(self):
        for change in ("bytes", "link"):
            with self.subTest(change=change), self.assertRaises(self.receiver.Refused):
                with self.receiver.materialize(self.root, ID) as sink:
                    f = sink.create("app.dump", 1, digest(b"a"))
                    f.write(b"b" if change == "bytes" else b"a")
                    if change == "link":
                        os.link(self.root / sink.source / "app.dump", self.root / "foreign")
                    sink.publish()
            self.assertFalse(self.target.exists())
            self.assertFalse(any(self.root.glob(".imbc-receive-*")))
        # A foreign alias is never removed to hide evidence of a local storage violation.
        self.assertEqual((self.root / "foreign").read_bytes(), b"a")

    def test_substituted_scratch_name_or_file_is_not_deleted_as_ours(self):
        with self.assertRaisesRegex(self.receiver.Refused, "^receiver_cleanup_incomplete$"):
            with self.receiver.materialize(self.root, ID) as sink:
                f = sink.create("app.dump", 1, digest(b"a"))
                f.write(b"a")
                stage = self.root / sink.source
                (stage / "app.dump").unlink()
                (stage / "app.dump").write_bytes(b"unrelated replacement")
                sink.publish()
        self.assertFalse(self.target.exists())
        self.assertEqual((stage / "app.dump").read_bytes(), b"unrelated replacement")

    def test_fsync_failure_after_rename_reports_uncertain_without_removing_result(self):
        real_fsync = os.fsync
        with self.assertRaisesRegex(self.receiver.Refused, "^receiver_publication_unconfirmed$"):
            with self.receiver.materialize(self.root, ID) as sink:
                sink.create("app.dump", 1, digest(b"a")).write(b"a")
                def fail_parent(fd):
                    if fd == sink.rootfd:
                        raise OSError("synthetic failure")
                    real_fsync(fd)
                with patch.object(self.receiver.os, "fsync", fail_parent):
                    sink.publish()
        self.assertEqual(list(self.root.iterdir()), [self.target])
        self.assertEqual((self.target / "app.dump").read_bytes(), b"a")


@unittest.skipUnless(shutil.which("gpg") and shutil.which("gpgconf"), "GnuPG not installed")
class EncryptedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        home = tempfile.TemporaryDirectory(prefix="imbc-checkpoint-gpg-")
        cls.home = Path(home.name)
        cls.addClassCleanup(home.cleanup)
        cls.addClassCleanup(subprocess.run, ["gpgconf", "--homedir", home.name, "--kill", "gpg-agent"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        cls.gpg = ["gpg", "--no-options", "--batch", "--homedir", home.name]
        cls.primary, cls.subkey = cls.key("IMBC envelope approved synthetic key")
        cls.other_primary, _ = cls.key("IMBC envelope other synthetic key")
        manifest, parts = fixture()
        body, cls.manifest_bytes = bundled(manifest, parts)
        cls.cipher = cls.encrypt(body, cls.primary)
        cls.other_cipher = cls.encrypt(body, cls.other_primary)
        cls.two_recipient_cipher = cls.encrypt(body, cls.primary, cls.other_primary)

    @classmethod
    def key(cls, identity):
        generation = [*cls.gpg, "--pinentry-mode", "loopback", "--passphrase", ""]
        subprocess.run([*generation, "--quick-generate-key", identity, "rsa2048", "cert", "1d"],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=25)
        primary, = cls.fingerprints(identity)
        subprocess.run([*generation, "--quick-add-key", primary, "rsa2048", "encr", "1d"],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=25)
        return cls.fingerprints(identity)

    @classmethod
    def fingerprints(cls, identity):
        output = subprocess.run([*cls.gpg, "--with-colons", "--with-subkey-fingerprint", "--list-keys", identity],
                                check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10).stdout
        return [line.split(b":")[9].decode("ascii") for line in output.splitlines() if line.startswith(b"fpr:")]

    @classmethod
    def encrypt(cls, body, *recipients):
        recipient_args = [value for recipient in recipients for value in ("--recipient", recipient)]
        return subprocess.run([*cls.gpg, "--trust-model", "always", "--compress-algo", "none",
                               *recipient_args, "--encrypt"],
                              input=body, check=True, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, timeout=25).stdout

    def verify(self, encrypted, manifest_bytes=None, *, recipient=None, expected_bytes=None, expected_sha=None,
               link=False, root=None):
        encrypted_path = self.home / "synthetic.gpg"
        encrypted_path.write_bytes(encrypted)
        if link:
            real = encrypted_path
            encrypted_path = self.home / "link.gpg"
            encrypted_path.symlink_to(real)
        cli = cli_pins(manifest_bytes if manifest_bytes is not None else self.manifest_bytes)
        if root is not None:
            cli[2] = str(RECEIVER)
            cli.extend(["--materialize-root", str(root)])
        return subprocess.run(
            [*cli,
             "--ciphertext", str(encrypted_path), "--gpg-home", str(self.home),
             "--ciphertext-bytes", str(expected_bytes if expected_bytes is not None else len(encrypted)),
             "--ciphertext-sha256", expected_sha if expected_sha is not None else digest(encrypted),
             "--recipient-primary-fingerprint", recipient if recipient is not None else self.primary],
            capture_output=True, timeout=25,
        )

    def accept(self, result):
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, b"IMBC_CHECKPOINT_ENVELOPE=verified mode=openpgp_integrity_verified parts=8\n")
        self.assertEqual(result.stderr, b"")

    def reject(self, result, reason=None):
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, b"")
        if reason is not None:
            receipt = "IMBC_CHECKPOINT_RECEIVER" if str(RECEIVER) in result.args else "IMBC_CHECKPOINT_ENVELOPE"
            self.assertEqual(result.stderr, f"{receipt}=refused reason={reason}\n".encode())
        self.assertNotIn(PRIVATE.encode(), result.stderr)
        for fingerprint in (self.primary, self.subkey, self.other_primary):
            self.assertNotIn(fingerprint.encode(), result.stderr)

    def test_verified_ciphertext_releases_only_generic_receipt(self):
        self.accept(self.verify(self.cipher, recipient=self.primary.lower()))
        self.accept(self.verify(self.other_cipher, recipient=self.other_primary))

    def test_both_secret_keys_available_but_only_matching_primary_is_accepted(self):
        self.reject(self.verify(self.other_cipher), "ciphertext_recipient_mismatch")
        self.reject(self.verify(self.cipher, recipient=self.other_primary), "ciphertext_recipient_mismatch")
        self.reject(self.verify(self.cipher, recipient=self.subkey), "ciphertext_recipient_mismatch")

    def test_refuses_two_recipients_even_if_decrypting_primary_is_approved(self):
        decrypted = subprocess.run([*self.gpg, "--status-fd", "2", "--decrypt"],
                                   input=self.two_recipient_cipher, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.PIPE, check=True, timeout=25)
        actual_primary = next(line.split()[3].decode("ascii") for line in decrypted.stderr.splitlines()
                              if line.startswith(b"[GNUPG:] DECRYPTION_KEY "))
        self.assertIn(actual_primary, (self.primary, self.other_primary))
        self.reject(self.verify(self.two_recipient_cipher, recipient=actual_primary),
                    "ciphertext_recipient_inventory_mismatch")

    def test_exact_ciphertext_hash_and_length_pins_even_when_decryption_would_succeed(self):
        self.reject(self.verify(self.cipher, expected_sha=digest(self.other_cipher)), "ciphertext_digest_mismatch")
        self.reject(self.verify(self.cipher, expected_bytes=len(self.cipher) - 1), "ciphertext_size_mismatch")
        self.reject(self.verify(self.cipher, expected_bytes=len(self.cipher) + 1), "ciphertext_size_mismatch")
        self.reject(self.verify(self.cipher, expected_bytes=PRIVATE), "invalid_ciphertext_receipt_pins")

    def test_ciphertext_rejects_nonbinary_or_symlink_input(self):
        armored = subprocess.run([*self.gpg, "--enarmor"], input=self.cipher, check=True,
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout
        self.reject(self.verify(armored), "invalid_ciphertext_format")
        self.reject(self.verify(self.cipher, link=True), "checkpoint_io_failed")

    def test_ciphertext_tampering_truncation_and_concatenation_even_with_matching_ciphertext_pins(self):
        for tampered in (self.cipher[:-1], self.cipher[:-1] + bytes([self.cipher[-1] ^ 1]),
                         self.cipher + b"malformed-tail", self.cipher + self.cipher):
            with self.subTest(size=len(tampered)):
                self.reject(self.verify(tampered))

    def test_wrong_manifest_with_large_ciphertext_aborts_feeder_without_success(self):
        self.reject(self.verify(self.cipher, b"manifest from a different checkpoint"), "manifest_pin_mismatch")

    def recovery_root(self):
        # A real private root below trusted, non-writable ancestors (not shared /tmp).
        tmp = tempfile.TemporaryDirectory(prefix=".imbc-receiver-test-", dir=Path.home().resolve())
        self.addCleanup(tmp.cleanup)
        return Path(tmp.name)

    def test_receiver_publishes_exact_manifest_and_all_flat_bytes_only(self):
        root = self.recovery_root()
        manifest, parts = fixture()
        for key, name in CHECKPOINT.OPTIONAL.items():
            value = archive([("nested/keep-opaque", PRIVATE.encode())])
            manifest["recovery"][key] = True
            manifest["parts"].append({"name": name, "bytes": len(value), "sha256": digest(value)})
            parts.append((name, value))
        raw = json.dumps(manifest, indent=3).encode() + b"\n"
        encrypted = self.encrypt(bundled(raw, parts)[0], self.primary)
        result = self.verify(encrypted, raw, root=root)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, b"IMBC_CHECKPOINT_RECEIVER=materialized parts=11\n")
        self.assertEqual(result.stderr, b"")
        target = root / ("checkpoint-" + ID)
        self.assertEqual(set(root.iterdir()), {target})
        self.assertEqual(target.stat().st_mode & 0o777, 0o700)
        contents = dict([("manifest.json", raw), *parts])
        self.assertEqual({f.name for f in target.iterdir()}, contents.keys())
        for name, data in contents.items():
            file = target / name
            self.assertEqual((file.stat().st_mode & 0o777, file.stat().st_nlink), (0o600, 1))
            self.assertEqual(file.read_bytes(), data)
        self.assertEqual((self.home / "synthetic.gpg").read_bytes(), encrypted)

    def test_verifier_remains_read_only_and_receiver_omits_undeclared_parts(self):
        root = self.recovery_root()
        self.accept(self.verify(self.cipher))
        self.assertEqual(list(root.iterdir()), [])
        result = self.verify(self.cipher, root=root)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, b"IMBC_CHECKPOINT_RECEIVER=materialized parts=8\n")
        self.assertEqual({f.name for f in (root / ("checkpoint-" + ID)).iterdir()},
                         {"manifest.json", *CHECKPOINT.REQUIRED})

    def test_receiver_rejects_late_auth_transport_and_archive_errors_without_publication(self):
        root = self.recovery_root()
        manifest, parts = fixture()
        body, raw = bundled(manifest, parts)
        bad_part = bundled(raw, parts[:-1] + [(parts[-1][0], b"X" * len(parts[-1][1]))])[0]
        occupied = sum(BLOCK + len(data) + (-len(data) % BLOCK) for _, data in [("manifest.json", raw), *parts])
        for encrypted, opts in [
                (self.other_cipher, {}), (self.cipher, {"expected_sha": "0" * 64}),
                (self.cipher, {"expected_bytes": len(self.cipher) + 1}),
                (self.cipher[:-1], {}), (self.two_recipient_cipher, {}),
                (self.encrypt(bad_part, self.primary), {}), (self.encrypt(body[:occupied + BLOCK], self.primary), {}),
                (self.encrypt(body + b"x", self.primary), {})]:
            with self.subTest(size=len(encrypted), fields=tuple(opts)):
                self.reject(self.verify(encrypted, root=root, **opts))
                self.assertEqual(list(root.iterdir()), [])
        args = cli_pins(raw)
        args[2] = str(RECEIVER)
        self.reject(subprocess.run([*args, "--materialize-root", str(root)], input=body, capture_output=True),
                    "incomplete_ciphertext_mode")
        bad_cli = subprocess.run([*args, "--materialize-root", str(root), PRIVATE], capture_output=True)
        self.assertEqual((bad_cli.returncode, bad_cli.stdout, bad_cli.stderr),
                         (2, b"", b"IMBC_CHECKPOINT_RECEIVER=refused reason=invalid_arguments\n"))

    def test_receiver_refuses_occupied_destination_and_insecure_or_symlink_root(self):
        base = self.recovery_root()
        root = base / "approved"
        root.mkdir(mode=0o700)
        target = root / ("checkpoint-" + ID)
        target.mkdir(mode=0o700)
        self.reject(self.verify(self.cipher, root=root), "receiver_destination_exists")
        self.assertEqual(list(target.iterdir()), [])
        target.rmdir()
        target.symlink_to(base / "absent")
        self.reject(self.verify(self.cipher, root=root), "receiver_destination_exists")
        self.assertTrue(target.is_symlink())
        target.unlink()
        alias = base / "link"
        alias.symlink_to(root)
        self.reject(self.verify(self.cipher, root=alias))
        root.chmod(0o750)
        self.reject(self.verify(self.cipher, root=root), "receiver_path_permissions")
        root.chmod(0o700)
        base.chmod(0o770)
        self.reject(self.verify(self.cipher, root=root), "receiver_path_permissions")
        base.chmod(0o700)
        alias.unlink()
        other_name = self.home / "synthetic-hardlink"
        os.link(self.home / "synthetic.gpg", other_name)
        try:
            self.reject(self.verify(self.cipher, root=root), "invalid_ciphertext_file")
        finally:
            other_name.unlink()
        self.assertEqual(list(root.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
