#!/usr/bin/env python3
"""Offline envelope checks; generate only synthetic payloads and GnuPG keys."""

import hashlib
import importlib.util
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parent.parent / "verify-release1-checkpoint.py"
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
        cls.identity = "IMBC envelope synthetic key"
        subprocess.run([*cls.gpg, "--pinentry-mode", "loopback", "--passphrase", "",
                        "--quick-generate-key", cls.identity, "rsa2048", "encr", "1d"],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=25)
        manifest, parts = fixture()
        body, cls.manifest_bytes = bundled(manifest, parts)
        cls.cipher = subprocess.run([*cls.gpg, "--trust-model", "always", "--compress-algo", "none",
                                     "--recipient", cls.identity, "--encrypt"],
                                    input=body, check=True, stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, timeout=25).stdout

    def verify(self, encrypted, manifest_bytes=None):
        encrypted_path = self.home / "synthetic.gpg"
        encrypted_path.write_bytes(encrypted)
        return subprocess.run([*cli_pins(manifest_bytes or self.manifest_bytes),
                               "--ciphertext", str(encrypted_path), "--gpg-home", str(self.home)],
                              capture_output=True, timeout=25)

    def test_verified_ciphertext_releases_only_generic_receipt(self):
        result = self.verify(self.cipher)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, b"IMBC_CHECKPOINT_ENVELOPE=verified mode=openpgp_integrity_verified parts=8\n")
        self.assertEqual(result.stderr, b"")

    def test_ciphertext_rejects_nonbinary_or_symlink_input(self):
        armored = subprocess.run([*self.gpg, "--enarmor"], input=self.cipher, check=True,
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout
        result = self.verify(armored)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, b"")
        self.assertEqual(result.stderr, b"IMBC_CHECKPOINT_ENVELOPE=refused reason=invalid_ciphertext_format\n")
        real = self.home / "actual-synthetic.gpg"
        real.write_bytes(self.cipher)
        link = self.home / "link.gpg"
        link.symlink_to(real)
        result = subprocess.run([*cli_pins(self.manifest_bytes), "--ciphertext", str(link),
                                 "--gpg-home", str(self.home)], capture_output=True, timeout=25)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, b"")
        self.assertEqual(result.stderr, b"IMBC_CHECKPOINT_ENVELOPE=refused reason=checkpoint_io_failed\n")

    def test_ciphertext_tail_after_full_plaintext_truncation_concatenation_and_wrong_pin(self):
        for tampered in (self.cipher[:-1], self.cipher[:-1] + bytes([self.cipher[-1] ^ 1]),
                         self.cipher + b"malformed-tail", self.cipher + self.cipher):
            with self.subTest(size=len(tampered)):
                result = self.verify(tampered)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b"")
                self.assertNotIn(PRIVATE.encode(), result.stderr)
        changed = self.verify(self.cipher, b"manifest from a different checkpoint")
        self.assertEqual(changed.returncode, 1)
        self.assertEqual(changed.stdout, b"")
        self.assertEqual(changed.stderr, b"IMBC_CHECKPOINT_ENVELOPE=refused reason=manifest_pin_mismatch\n")


if __name__ == "__main__":
    unittest.main()
