#!/usr/bin/env python3
"""Verify the restricted Release 1 checkpoint envelope without extracting it."""

import argparse
from collections import Counter
from datetime import datetime
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
from threading import Thread


BLOCK = 512
MAX_END = 21 * BLOCK  # Two end blocks, plus up to 19 blocks of record padding.
MAX_MANIFEST = 64 * 1024
MAX_PART = 8**11 - 1  # POSIX USTAR size field: 11 octal digits and a NUL.
MAX_TOTAL = 48 * 1024**3  # Limit combined payload bytes before reading them.
MAX_CIPHERTEXT = 49 * 1024**3  # Room for headers and OpenPGP framing.
CHUNK = 1024 * 1024
REQUIRED = (
    "app.dump", "keycloak.dump", "globals.sql", "rustfs.tar",
    "checkpoint-evidence.json", "recovery-config.tar", "recovery-source.tar", "image-evidence.json",
)
OPTIONAL = {
    "image_archive": "immutable-images.tar",
    "edge_config": "edge-config.tar",
    "mailpit": "mailpit.tar",
}
SOURCE_HASHES = (
    "live_source_sha256", "postgres_container_id", "postgres_volume_sha256",
    "rustfs_container_id", "rustfs_volume_sha256",
)
UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
SHA = re.compile(r"[0-9a-f]{64}")
REVISION = re.compile(r"[0-9a-f]{40}")
T0 = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
PG_SYSTEM_ID = re.compile(r"[1-9][0-9]{0,19}")
CIPHER_BYTES = re.compile(r"[1-9][0-9]{0,10}")
FINGERPRINT = re.compile(rb"(?:[0-9A-Fa-f]{40}|[0-9A-Fa-f]{64})")


class Refused(Exception):
    """All refusal messages are fixed reason codes, never content from the input."""


def matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def valid_t0(value):
    if not matches(T0, value):
        return False
    try:
        datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        return False
    return True


def fields(obj, allowed, reason):
    if not isinstance(obj, dict) or set(obj) != set(allowed):
        raise Refused(reason)


def unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise Refused("duplicate_manifest_field")
    return obj


def parse_manifest(raw, checkpoint_id, t0, expected_sha):
    if not hmac.compare_digest(hashlib.sha256(raw).hexdigest(), expected_sha):
        raise Refused("manifest_pin_mismatch")
    try:
        obj = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
    except (ValueError, RecursionError):
        raise Refused("invalid_manifest_json") from None
    fields(obj, ("version", "checkpoint_id", "t0", "source", "recovery", "parts"), "invalid_manifest_fields")
    if type(obj["version"]) is not int or obj["version"] != 1:
        raise Refused("unsupported_manifest_version")
    if obj["checkpoint_id"] != checkpoint_id or obj["t0"] != t0:
        raise Refused("checkpoint_pin_mismatch")

    source = obj["source"]
    fields(source, ("vm", "compose_project", "boot_id", "revision", "postgres_system_id", *SOURCE_HASHES),
           "invalid_source_fields")
    if (source["vm"] != "imbc-dev" or source["compose_project"] != "imbc"
            or not matches(UUID, source["boot_id"]) or not matches(REVISION, source["revision"])
            or not matches(PG_SYSTEM_ID, source["postgres_system_id"])
            or int(source["postgres_system_id"]) >= 2**64
            or any(not matches(SHA, source[name]) for name in SOURCE_HASHES)
            or source["postgres_container_id"] == source["rustfs_container_id"]
            or source["postgres_volume_sha256"] == source["rustfs_volume_sha256"]):
        raise Refused("invalid_source_binding")

    recovery = obj["recovery"]
    fields(recovery, OPTIONAL, "invalid_recovery_fields")
    if any(type(flag) is not bool for flag in recovery.values()):
        raise Refused("invalid_recovery_fields")
    names = (*REQUIRED, *(name for key, name in OPTIONAL.items() if recovery[key]))
    parts = obj["parts"]
    if not isinstance(parts, list) or len(parts) != len(names):
        raise Refused("invalid_part_inventory")
    total = 0
    for part, name in zip(parts, names):
        fields(part, ("name", "bytes", "sha256"), "invalid_part_fields")
        if part["name"] != name:
            raise Refused("invalid_part_inventory")
        if type(part["bytes"]) is not int or not 0 < part["bytes"] <= MAX_PART:
            raise Refused("invalid_part_size")
        if not matches(SHA, part["sha256"]):
            raise Refused("invalid_part_digest")
        total += part["bytes"]
    if total > MAX_TOTAL:
        raise Refused("payload_limit_exceeded")
    return parts


def read_exact(stream, size):
    data = stream.read(size)
    if len(data) != size:
        raise Refused("truncated_archive")
    return data


def octal(data):
    if re.fullmatch(rb" *[0-7]+[\x00 ]*", data) is None:
        raise Refused("invalid_tar_number")
    return int(data.strip(b" \x00"), 8)


def tar_header(stream, name):
    header = read_exact(stream, BLOCK)
    expected_name = name.encode("ascii").ljust(100, b"\0")
    if (header[:100] != expected_name or header[156:157] not in (b"0", b"\0")
            or any(header[157:257]) or header[257:265] != b"ustar\x0000" or any(header[345:])):
        raise Refused("invalid_tar_member")
    checksum = sum(header[:148]) + 8 * 32 + sum(header[156:])
    if octal(header[148:156]) != checksum:
        raise Refused("invalid_tar_checksum")
    for start, end in ((100, 108), (108, 116), (116, 124), (136, 148)):
        octal(header[start:end])  # mode, uid, gid, mtime; no binary/base-256 fields.
    for field in (header[329:337], header[337:345]):
        if field.strip(b" \x00") and octal(field) != 0:
            raise Refused("invalid_tar_device")
    return octal(header[124:136])


def tar_padding(stream, size):
    if any(read_exact(stream, -size % BLOCK)):
        raise Refused("invalid_tar_padding")


def verify_archive(stream, checkpoint_id, t0, manifest_sha, receiver=None):
    size = tar_header(stream, "manifest.json")
    if not 0 < size <= MAX_MANIFEST:
        raise Refused("invalid_manifest_size")
    raw = read_exact(stream, size)
    parts = parse_manifest(raw, checkpoint_id, t0, manifest_sha)
    tar_padding(stream, size)
    if receiver is not None:
        receiver.create("manifest.json", size, manifest_sha).write(raw)
    for part in parts:
        size = tar_header(stream, part["name"])
        if size != part["bytes"]:
            raise Refused("part_size_mismatch")
        digest = hashlib.sha256()
        output = receiver.create(part["name"], size, part["sha256"]) if receiver is not None else None
        remaining = size
        while remaining:
            chunk = read_exact(stream, min(remaining, CHUNK))
            digest.update(chunk)
            if output is not None:
                output.write(chunk)
            remaining -= len(chunk)
        if not hmac.compare_digest(digest.hexdigest(), part["sha256"]):
            raise Refused("part_digest_mismatch")
        tar_padding(stream, size)
    if any(read_exact(stream, 2 * BLOCK)):
        raise Refused("missing_tar_end")
    extra = stream.read(MAX_END - 2 * BLOCK + 1)
    if len(extra) > MAX_END - 2 * BLOCK or len(extra) % BLOCK or any(extra):
        raise Refused("invalid_tar_end")
    return len(parts)


class GpgStatus:
    """Collect only the evidence required to accept one public-key encrypted message."""

    def __init__(self):
        self.events = []
        self.invalid = False

    def read(self, stream):
        expected = {b"ENC_TO", b"BEGIN_DECRYPTION", b"DECRYPTION_INFO", b"DECRYPTION_OKAY", b"END_DECRYPTION"}
        failures = {b"BADMDC", b"ERRMDC", b"DECRYPTION_FAILED", b"ERROR", b"FAILURE", b"NODATA"}
        try:
            while line := stream.readline(4097):
                if len(line) > 4096 or not line.endswith(b"\n") or not line.startswith(b"[GNUPG:] "):
                    self.invalid = True
                    continue
                tags = line[9:-1].split()
                if not tags:
                    self.invalid = True
                    continue
                label = tags[0]
                if label in failures:
                    self.invalid = True
                if label in expected or label in (b"DECRYPTION_KEY", b"GOODMDC"):
                    if len(self.events) < 8:
                        values = tags[1:] if label in (b"ENC_TO", b"DECRYPTION_INFO", b"DECRYPTION_KEY") else []
                        self.events.append((label, values))
                    else:
                        self.invalid = True
        except OSError:
            self.invalid = True

    def check(self, returncode, expected_recipient):
        tags = Counter(label for label, _ in self.events)
        required = {b"DECRYPTION_KEY", b"BEGIN_DECRYPTION", b"DECRYPTION_INFO",
                    b"DECRYPTION_OKAY", b"END_DECRYPTION"}
        if (returncode or self.invalid or any(tags[label] != 1 for label in required)
                or tags[b"GOODMDC"] > 1):
            raise Refused("ciphertext_integrity_not_verified")
        info = next(args for label, args in self.events if label == b"DECRYPTION_INFO")
        if (len(info) not in (2, 3, 4)
                or any(re.fullmatch(rb"[0-9]{1,3}", item) is None for item in info)):
            raise Refused("ciphertext_integrity_not_verified")
        mdc, cipher, *additional = (int(item) for item in info)
        aead = additional[0] if additional else 0
        if cipher == 0 or not ((mdc == 2 and aead == 0 and tags[b"GOODMDC"] == 1)
                               or (mdc == 0 and aead in (1, 2, 3))):
            raise Refused("ciphertext_integrity_not_verified")
        if tags[b"ENC_TO"] != 1:
            raise Refused("ciphertext_recipient_inventory_mismatch")
        enc_to = next(args for label, args in self.events if label == b"ENC_TO")
        if (len(enc_to) != 3 or re.fullmatch(rb"[0-9A-Fa-f]{16}", enc_to[0]) is None
                or re.fullmatch(rb"[1-9][0-9]{0,2}", enc_to[1]) is None
                or re.fullmatch(rb"(?:0|[1-9][0-9]{0,4})", enc_to[2]) is None):
            raise Refused("ciphertext_recipient_not_verified")
        recipient = next(args for label, args in self.events if label == b"DECRYPTION_KEY")
        if (len(recipient) != 3 or len(recipient[2]) != 1
                or any(FINGERPRINT.fullmatch(arg) is None for arg in recipient[:2])):
            raise Refused("ciphertext_recipient_not_verified")
        # The first fingerprint may identify an encryption subkey; bind the enclosing primary key.
        if not hmac.compare_digest(recipient[1].upper(), expected_recipient):
            raise Refused("ciphertext_recipient_mismatch")


class CiphertextTransfer:
    """Feed GnuPG without buffered writes, checking the exact sequence sent."""

    def __init__(self, expected_bytes, expected_sha):
        self.expected_bytes = expected_bytes
        self.expected_sha = expected_sha
        self.refusal = "ciphertext_input_not_verified"

    def write(self, source, sink):
        digest = hashlib.sha256()
        remaining = self.expected_bytes
        try:
            with sink:
                while remaining:
                    pending = memoryview(source.read(min(remaining, CHUNK)))
                    if not pending:
                        self.refusal = "ciphertext_size_mismatch"
                        return
                    while pending:
                        written = os.write(sink.fileno(), pending)
                        if not written:
                            return
                        digest.update(pending[:written])
                        remaining -= written
                        pending = pending[written:]
                if source.read(1):
                    self.refusal = "ciphertext_size_mismatch"
                    return
        except OSError:
            return
        if not hmac.compare_digest(digest.hexdigest(), self.expected_sha):
            self.refusal = "ciphertext_digest_mismatch"
        else:
            self.refusal = None

    def check(self):
        if self.refusal is not None:
            raise Refused(self.refusal)


def verify_ciphertext(path, gpg_home, expected_bytes, expected_sha, expected_recipient,
                      checkpoint_id, t0, manifest_sha, receiver=None):
    encrypted = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(encrypted, "rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_CIPHERTEXT:
            raise Refused("invalid_ciphertext_file")
        if receiver is not None and info.st_nlink != 1:
            raise Refused("invalid_ciphertext_file")
        if info.st_size != expected_bytes:
            raise Refused("ciphertext_size_mismatch")
        # The capture format starts with a public-key session packet (OpenPGP tag 1).
        if os.pread(source.fileno(), 1, 0) not in (b"\xc1", b"\x84", b"\x85", b"\x86"):
            raise Refused("invalid_ciphertext_format")
        status_fd, child_status_fd = os.pipe()
        try:
            status_stream = os.fdopen(status_fd, "rb")
            status_fd = None
            with status_stream, subprocess.Popen(
                ["gpg", "--no-options", "--homedir", str(gpg_home), "--batch", "--no-tty",
                 "--no-auto-key-import", "--no-auto-key-retrieve", "--no-auto-check-trustdb",
                 "--disable-dirmngr", "--no-symkey-cache", "--pinentry-mode", "error",
                 "--status-fd", str(child_status_fd), "--decrypt"],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                pass_fds=(child_status_fd,),
            ) as process:
                os.close(child_status_fd)
                child_status_fd = None
                status = GpgStatus()
                transfer = CiphertextTransfer(expected_bytes, expected_sha)
                reader = Thread(target=status.read, args=(status_stream,))
                writer = Thread(target=transfer.write, args=(source, process.stdin))
                started = []
                try:
                    reader.start()
                    started.append(reader)
                    writer.start()
                    started.append(writer)
                    archive_result = verify_archive(process.stdout, checkpoint_id, t0, manifest_sha, receiver)
                    returncode = process.wait()
                except BaseException:
                    # Closing the only pipe reader breaks a blocked feeder; it then closes stdin.
                    process.kill()
                    process.wait()
                    raise
                finally:
                    for worker in started:
                        worker.join()
                transfer.check()
                status.check(returncode, expected_recipient)
                return archive_result
        finally:
            for fd in (status_fd, child_status_fd):
                if fd is not None:
                    os.close(fd)


def main(materializer=None):
    if materializer is None:
        parser = argparse.ArgumentParser(description=__doc__)
        receipt = "IMBC_CHECKPOINT_ENVELOPE"
    else:
        class ReceiverParser(argparse.ArgumentParser):
            def error(self, _message):
                self.exit(2, "IMBC_CHECKPOINT_RECEIVER=refused reason=invalid_arguments\n")
        parser = ReceiverParser(description=__doc__, allow_abbrev=False)
        receipt = "IMBC_CHECKPOINT_RECEIVER"
    parser.add_argument("--checkpoint-id", required=True, help="expected UUID from the restricted capture receipt")
    parser.add_argument("--t0", required=True, help="expected UTC YYYY-MM-DDTHH:MM:SSZ from that receipt")
    parser.add_argument("--manifest-sha256", required=True, help="expected SHA-256 of exact manifest.json bytes")
    parser.add_argument("--ciphertext", type=Path, help="verify an OpenPGP encrypted regular file using a local key")
    parser.add_argument("--gpg-home", type=Path, help="dedicated recovery GnuPG home, required with --ciphertext")
    parser.add_argument("--ciphertext-bytes", help="exact positive ciphertext length from the capture receipt")
    parser.add_argument("--ciphertext-sha256", help="exact ciphertext SHA-256 from the capture receipt")
    parser.add_argument("--recipient-primary-fingerprint", help="approved recovery primary key fingerprint")
    if materializer is not None:
        parser.description = "Verify ciphertext and publish flat parts under a private recovery root."
        parser.add_argument("--materialize-root", type=Path, required=True,
                            help="existing private directory on operator-verified encrypted storage")
    args = parser.parse_args()
    ciphertext_fields = (args.ciphertext, args.gpg_home, args.ciphertext_bytes, args.ciphertext_sha256,
                         args.recipient_primary_fingerprint)
    try:
        if (not matches(UUID, args.checkpoint_id) or not valid_t0(args.t0)
                or not matches(SHA, args.manifest_sha256)):
            raise Refused("invalid_capture_receipt_pins")
        pins = (args.checkpoint_id, args.t0, args.manifest_sha256)
        if materializer is not None or any(value is not None for value in ciphertext_fields):
            if any(value is None for value in ciphertext_fields):
                raise Refused("incomplete_ciphertext_mode")
            recipient = args.recipient_primary_fingerprint.encode("ascii", "replace")
            if (FINGERPRINT.fullmatch(recipient) is None
                    or not matches(CIPHER_BYTES, args.ciphertext_bytes)
                    or int(args.ciphertext_bytes) > MAX_CIPHERTEXT
                    or not matches(SHA, args.ciphertext_sha256)):
                raise Refused("invalid_ciphertext_receipt_pins")
            arguments = (args.ciphertext, args.gpg_home, int(args.ciphertext_bytes),
                         args.ciphertext_sha256, recipient.upper(), *pins)
            if materializer is not None:
                with materializer(args.materialize_root, args.checkpoint_id) as receiver:
                    count = verify_ciphertext(*arguments, receiver=receiver)
                    receiver.publish()
                print(f"IMBC_CHECKPOINT_RECEIVER=materialized parts={count}")
                return 0
            count = verify_ciphertext(*arguments)
            protection = "openpgp_integrity_verified"
        else:
            count = verify_archive(sys.stdin.buffer, *pins)
            protection = "plaintext_stream_only"
    except KeyboardInterrupt:
        print(f"{receipt}=refused reason=verification_interrupted", file=sys.stderr)
        return 130
    except (Refused, OSError) as error:
        reason = str(error) if isinstance(error, Refused) else "checkpoint_io_failed"
        print(f"{receipt}=refused reason={reason}", file=sys.stderr)
        return 1
    print(f"IMBC_CHECKPOINT_ENVELOPE=verified mode={protection} parts={count}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
