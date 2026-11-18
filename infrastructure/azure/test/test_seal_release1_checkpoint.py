"""A real GnuPG writer/receiver round trip using only synthetic closed parts."""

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
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
SEAL = HERE.parent / "seal-release1-checkpoint.py"
VERIFY = HERE.parent / "verify-release1-checkpoint.py"
SPEC = importlib.util.spec_from_file_location("fixtures", HERE / "verify-release1-checkpoint.test.py")
FIXTURE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(FIXTURE)
WRITER_SPEC = importlib.util.spec_from_file_location("checkpoint_writer", SEAL)
WRITER = importlib.util.module_from_spec(WRITER_SPEC)
WRITER_SPEC.loader.exec_module(WRITER)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def raw(value):
    return json.dumps(value).encode("utf-8")


class PacketFramingTests(unittest.TestCase):
    key_id = b"ABCDEFGH"
    fingerprint = b"abcdefghijklmnopqrst"
    allowed = {(key_id, fingerprint, 1)}

    @staticmethod
    def packet(tag, payload):
        return bytes([0xc0 | tag, len(payload)]) + payload

    def verify(self, encrypted):
        WRITER.verify_ciphertext_recipient(io.BytesIO(encrypted), len(encrypted), self.allowed)

    def test_packet_inventory_and_recipient_negatives(self):
        session = self.packet(1, b"\x03" + self.key_id + b"\x01\x0a")
        symmetric = self.packet(3, b"\x04\x0c")
        data = self.packet(18, b"\x01opaque")
        self.verify(session + data)
        for name, message, reason in (
            ("second public", session + session + data, "ciphertext_recipient_inventory_mismatch"),
            ("symmetric first", symmetric + session + data, "ciphertext_recipient_inventory_mismatch"),
            ("symmetric second", session + symmetric + data, "ciphertext_recipient_inventory_mismatch"),
            ("trailing public", session + data + session, "ciphertext_recipient_inventory_mismatch"),
            ("trailing symmetric", session + data + symmetric, "ciphertext_recipient_inventory_mismatch"),
            ("unknown key", self.packet(1, b"\x03UNLISTED\x01\x0a") + data, "ciphertext_recipient_mismatch"),
            ("hidden key", self.packet(1, b"\x03" + bytes(8) + b"\x01\x0a") + data, "ciphertext_recipient_mismatch"),
            ("wrong algorithm", self.packet(1, b"\x03" + self.key_id + b"\x02\x0a") + data, "ciphertext_recipient_mismatch"),
            ("truncated data", session + data[:-1], "ciphertext_packet_framing"),
            ("unprotected data", session + self.packet(9, b"plaintext"), "ciphertext_recipient_inventory_mismatch"),
        ):
            with self.subTest(name=name), self.assertRaisesRegex(WRITER.Refused, f"^{reason}$"):
                self.verify(message)

    def test_full_fingerprint_packet_and_partial_length_stream(self):
        session = self.packet(1, b"\x06\x15\x04" + self.fingerprint + b"\x01\x0a")
        data = b"\xd2\xe9\x02" + b"c" * 511
        self.verify(session + data + b"\x01d")
        for message, reason in (
            (session + data, "ciphertext_packet_framing"),
            (session + data + b"\x01d" + self.packet(3, b"\x01"), "ciphertext_recipient_inventory_mismatch"),
            (self.packet(1, b"\x06\x15\x04" + bytes(20) + b"\x01\x0a") + data + b"\x01d", "ciphertext_recipient_mismatch"),
        ):
            with self.assertRaisesRegex(WRITER.Refused, f"^{reason}$"):
                self.verify(message)


@unittest.skipUnless(shutil.which("gpg") and shutil.which("gpgconf"), "GnuPG not installed")
class GpgWriterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory(prefix="imbc-seal-gpg-")
        cls.addClassCleanup(temp.cleanup)
        root = Path(temp.name)
        homes = [root / name for name in ("receiver", "capture")]
        cls.receiver, cls.capture = homes
        for home in homes:
            home.mkdir(mode=0o700)
            cls.addClassCleanup(subprocess.run, ["gpgconf", "--homedir", str(home), "--kill", "gpg-agent"],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        cls.recipient, cls.subkey = cls.key("IMBC synthetic approved recovery")
        cls.other_recipient, cls.other_subkey = cls.key("IMBC synthetic second recovery")
        cls.certification_only, = cls.key("IMBC synthetic certification only", encrypt=False)
        cls.primary_encryption, = cls.key("IMBC synthetic primary encryption", encrypt=False, primary_usage="encr")
        cls.adsk_recipient = None
        if b"--quick-add-adsk" in cls.gpg(cls.receiver, "--dump-options").splitlines():
            cls.adsk_recipient, _ = cls.key("IMBC synthetic ADSK recovery")
            cls.gpg(cls.receiver, "--quick-add-adsk", cls.adsk_recipient, cls.other_subkey)
        public = cls.gpg(cls.receiver, "--export", cls.recipient, cls.other_recipient, cls.certification_only,
                         cls.primary_encryption, *([cls.adsk_recipient] if cls.adsk_recipient else []))
        cls.gpg(cls.capture, "--import", payload=public)

    @classmethod
    def gpg(cls, home, *args, payload=None):
        return subprocess.run(["gpg", "--no-options", "--homedir", str(home), "--batch", *args],
                              input=payload, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              check=True, timeout=30).stdout

    @classmethod
    def key(cls, name, *, encrypt=True, primary_usage="cert"):
        options = ("--pinentry-mode", "loopback", "--passphrase", "")
        cls.gpg(cls.receiver, *options, "--quick-generate-key", name, "rsa2048", primary_usage, "1d")
        if encrypt:
            primary, = cls.fingerprints(name)
            cls.gpg(cls.receiver, *options, "--quick-add-key", primary, "rsa2048", "encr", "1d")
        return cls.fingerprints(name)

    @classmethod
    def fingerprints(cls, uid):
        listing = cls.gpg(cls.receiver, "--with-colons", "--with-subkey-fingerprint", "--list-keys", uid)
        return [line.split(b":")[9].decode("ascii") for line in listing.splitlines() if line.startswith(b"fpr:")]

    def setUp(self):
        root = tempfile.TemporaryDirectory(prefix="imbc-seal-files-")
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.source = self.root / "parts"
        self.source.mkdir(mode=0o700)
        self.destination = self.root / "delivery"
        self.destination.mkdir(mode=0o700)
        self.out = self.destination / "new-envelope"
        self.approval_file = self.root / "private-capture-approval.json"
        self.plan, pieces = FIXTURE.fixture()
        self.plan["recipient_primary_fingerprint"] = self.recipient
        for name, data in pieces:
            p = self.source / name
            p.write_bytes(data)
            p.chmod(0o600)

    def write(self, *, pinned_sha=None, home=None):
        approval = raw(self.plan)
        self.approval_file.write_bytes(approval)
        self.approval_file.chmod(0o600)
        return subprocess.run(
            [sys.executable, "-I", str(SEAL), "--parts", str(self.source), "--approval", str(self.approval_file),
             "--approval-sha256", pinned_sha if pinned_sha is not None else sha(approval),
             "--gpg-home", str(home or self.capture), "--output", str(self.out)],
            capture_output=True, timeout=25,
        )

    def receive(self, receipt, *, override_recipient=None):
        return subprocess.run(
            [sys.executable, "-I", str(VERIFY), "--ciphertext", str(self.out / "checkpoint.gpg"),
             "--gpg-home", str(self.receiver), "--checkpoint-id", receipt["checkpoint_id"], "--t0", receipt["t0"],
             "--manifest-sha256", receipt["manifest_sha256"], "--ciphertext-bytes", str(receipt["ciphertext_bytes"]),
             "--ciphertext-sha256", receipt["ciphertext_sha256"], "--recipient-primary-fingerprint",
             override_recipient if override_recipient is not None else receipt["recipient_primary_fingerprint"]],
            capture_output=True, timeout=25,
        )

    def refuse(self, result, reason=None):
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(result.stdout, b"")
        if reason:
            self.assertEqual(result.stderr, f"IMBC_CHECKPOINT_SEAL=refused reason={reason}\n".encode())
        for text in (FIXTURE.PRIVATE, str(self.root), self.recipient, self.other_recipient):
            self.assertNotIn(text.encode(), result.stderr)
        self.assertFalse((self.out / "transport-receipt.json").exists())

    def test_exact_round_trip_with_public_only_capture_home_and_single_approved_recipient(self):
        part = FIXTURE.archive([("synthetic-caddy", b"synthetic config" * 65536)])
        extra = self.source / "edge-config.tar"
        extra.write_bytes(part)
        extra.chmod(0o400)
        self.plan["recovery"]["edge_config"] = True
        self.plan["parts"].append({"name": extra.name, "bytes": len(part), "sha256": sha(part)})
        result = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, b"IMBC_CHECKPOINT_SEAL=sealed_transport_only\n")
        self.assertEqual(result.stderr, b"")
        self.assertEqual({item.name for item in self.out.iterdir()}, {"checkpoint.gpg", "transport-receipt.json"})
        self.assertEqual(stat.S_IMODE(self.out.stat().st_mode), 0o700)
        self.assertTrue(all(stat.S_IMODE(item.stat().st_mode) == 0o600 for item in self.out.iterdir()))
        receipt = json.loads((self.out / "transport-receipt.json").read_bytes())
        encrypted = (self.out / "checkpoint.gpg").read_bytes()
        self.assertNotIn(FIXTURE.PRIVATE.encode(), encrypted)
        self.assertEqual(receipt["capture_approval_sha256"], sha(self.approval_file.read_bytes()))
        self.assertEqual(receipt["ciphertext_bytes"], len(encrypted))
        self.assertEqual(receipt["ciphertext_sha256"], sha(encrypted))
        self.assertEqual(receipt["recipient_primary_fingerprint"], self.recipient)
        self.assertEqual(receipt["part_count"], 9)
        self.assertFalse(receipt["point_in_time_verified"] or receipt["restore_verified"])
        accepted = self.receive(receipt)
        self.assertEqual(accepted.returncode, 0, accepted.stderr)
        self.assertEqual(accepted.stdout, b"IMBC_CHECKPOINT_ENVELOPE=verified mode=openpgp_integrity_verified parts=9\n")
        alternate = self.receive(receipt, override_recipient=self.other_recipient)
        self.assertEqual(alternate.returncode, 1)
        self.assertEqual(alternate.stdout, b"")
        self.assertIn(b"ciphertext_recipient_mismatch", alternate.stderr)

    def test_approved_primary_that_itself_encrypts_is_accepted(self):
        self.plan["recipient_primary_fingerprint"] = self.primary_encryption
        result = self.write()
        self.assertEqual(result.returncode, 0, result.stderr)
        receipt = json.loads((self.out / "transport-receipt.json").read_bytes())
        self.assertEqual(self.receive(receipt).returncode, 0)

    def test_real_adsk_emits_second_pkesk_but_writer_refuses_before_publication(self):
        if not self.adsk_recipient:
            self.skipTest("GnuPG does not support --quick-add-adsk")
        encrypted = self.gpg(self.capture, "--trust-model", "always", "--compress-algo", "none", "--force-mdc",
                             "--recipient", self.adsk_recipient, "--encrypt", payload=b"synthetic ADSK control")
        packets = self.gpg(self.capture, "--list-only", "--list-packets", payload=encrypted)
        self.assertEqual(packets.count(b":pubkey enc packet:"), 2, packets)
        self.assertIn(self.other_subkey[-16:].encode("ascii"), packets)
        self.plan["recipient_primary_fingerprint"] = self.adsk_recipient
        self.refuse(self.write(), "ciphertext_recipient_inventory_mismatch")
        self.assertFalse((self.out / "checkpoint.gpg").exists())
        self.assertFalse(self.out.exists())

    def test_manual_approval_hash_and_exact_utc_are_required(self):
        self.refuse(self.write(pinned_sha="b" * 64), "approval_pin_mismatch")
        self.plan["t0"] = "2026-11-18T20:11:00+00:00"
        self.refuse(self.write(), "invalid_approval_t0")
        self.assertFalse(self.out.exists())

    def test_payload_with_matching_size_but_wrong_hash_leaves_no_deliverable(self):
        part = self.source / "app.dump"
        present = part.read_bytes()
        part.write_bytes(b"X" + present[1:])
        self.refuse(self.write(), "part_digest_mismatch")
        self.assertFalse(self.out.exists())

    def test_writable_directory_unlisted_file_symlink_and_hard_link_are_refused(self):
        unauthorized = self.source / "globals.restore.sql"
        unauthorized.touch()
        self.refuse(self.write(), "part_inventory_mismatch")
        unauthorized.unlink()
        self.source.chmod(0o755)
        self.refuse(self.write(), "directory_not_private")
        self.source.chmod(0o700)
        part = self.source / "globals.sql"
        saved = self.root / "same-inode"
        part.rename(saved)
        part.symlink_to(saved)
        self.refuse(self.write(), "private_io_or_gpg_failed")
        part.unlink()
        os.link(saved, part)
        self.refuse(self.write(), "input_not_private_regular")
        self.assertFalse(self.out.exists())

    def test_secret_keyring_encryption_subkey_and_unknown_primary_are_refused(self):
        self.refuse(self.write(home=self.receiver), "gpg_keyring_contains_secret_key")
        orphan = self.root / "synthetic-orphan-key-home"
        orphan.mkdir(mode=0o700)
        (orphan / "private-keys-v1.d").mkdir(mode=0o700)
        (orphan / "private-keys-v1.d" / "synthetic-orphan.key").touch()
        self.refuse(self.write(home=orphan), "gpg_keyring_contains_secret_key")
        self.plan["recipient_primary_fingerprint"] = self.subkey
        self.refuse(self.write(), "gpg_primary_recipient_not_found")
        self.plan["recipient_primary_fingerprint"] = "E" * 40
        self.refuse(self.write())
        self.assertFalse(self.out.exists())

    def test_recipient_without_an_ordinary_encryption_key_is_not_published(self):
        self.plan["recipient_primary_fingerprint"] = self.certification_only
        self.refuse(self.write(), "gpg_primary_recipient_no_encryption_key")
        self.assertFalse(self.out.exists())

    def test_existing_output_is_never_replaced(self):
        self.out.mkdir(mode=0o700)
        prior = self.out / "prior-file"
        prior.write_bytes(b"synthetic prior result")
        self.refuse(self.write(), "private_io_or_gpg_failed")
        self.assertEqual(prior.read_bytes(), b"synthetic prior result")
        self.assertEqual(list(self.out.iterdir()), [prior])


if __name__ == "__main__":
    unittest.main()
