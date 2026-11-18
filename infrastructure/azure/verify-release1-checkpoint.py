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
MAX_END = 20 * BLOCK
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
    return octal(header[124:136])


def tar_padding(stream, size):
    if any(read_exact(stream, -size % BLOCK)):
        raise Refused("invalid_tar_padding")


def verify_archive(stream, checkpoint_id, t0, manifest_sha):
    size = tar_header(stream, "manifest.json")
    if not 0 < size <= MAX_MANIFEST:
        raise Refused("invalid_manifest_size")
    parts = parse_manifest(read_exact(stream, size), checkpoint_id, t0, manifest_sha)
    tar_padding(stream, size)
    for part in parts:
        size = tar_header(stream, part["name"])
        if size != part["bytes"]:
            raise Refused("part_size_mismatch")
        digest = hashlib.sha256()
        remaining = size
        while remaining:
            chunk = read_exact(stream, min(remaining, CHUNK))
            digest.update(chunk)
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

    def read(self, fd):
        expected = {b"BEGIN_DECRYPTION", b"DECRYPTION_INFO", b"DECRYPTION_OKAY", b"END_DECRYPTION"}
        failures = {b"BADMDC", b"ERRMDC", b"DECRYPTION_FAILED", b"ERROR", b"FAILURE", b"NODATA"}
        try:
            with os.fdopen(fd, "rb") as stream:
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
                            self.events.append((label, tags[1:] if label == b"DECRYPTION_INFO" else []))
                        else:
                            self.invalid = True
        except OSError:
            self.invalid = True

    def check(self, returncode):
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


def verify_ciphertext(path, gpg_home, checkpoint_id, t0, manifest_sha):
    encrypted = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(encrypted, "rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_CIPHERTEXT:
            raise Refused("invalid_ciphertext_file")
        # The capture format starts with a public-key session packet (OpenPGP tag 1).
        if os.pread(source.fileno(), 1, 0) not in (b"\xc1", b"\x84", b"\x85", b"\x86"):
            raise Refused("invalid_ciphertext_format")
        status_fd, child_status_fd = os.pipe()
        try:
            with subprocess.Popen(
                ["gpg", "--no-options", "--homedir", str(gpg_home), "--batch", "--no-tty",
                 "--no-auto-key-import", "--no-auto-key-retrieve", "--no-auto-check-trustdb",
                 "--disable-dirmngr", "--no-symkey-cache", "--pinentry-mode", "error",
                 "--status-fd", str(child_status_fd), "--decrypt"],
                stdin=source, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, pass_fds=(child_status_fd,),
            ) as process:
                os.close(child_status_fd)
                child_status_fd = None
                status = GpgStatus()
                reader = Thread(target=status.read, args=(status_fd,))
                reader.start()
                status_fd = None
                try:
                    archive_result = verify_archive(process.stdout, checkpoint_id, t0, manifest_sha)
                except BaseException:
                    process.kill()
                    raise
                finally:
                    returncode = process.wait()
                    reader.join()
                status.check(returncode)
                return archive_result
        finally:
            for fd in (status_fd, child_status_fd):
                if fd is not None:
                    os.close(fd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint-id", required=True, help="expected UUID from the restricted capture receipt")
    parser.add_argument("--t0", required=True, help="expected UTC YYYY-MM-DDTHH:MM:SSZ from that receipt")
    parser.add_argument("--manifest-sha256", required=True, help="expected SHA-256 of exact manifest.json bytes")
    parser.add_argument("--ciphertext", type=Path, help="verify an OpenPGP encrypted regular file using a local key")
    parser.add_argument("--gpg-home", type=Path, help="dedicated recovery GnuPG home, required with --ciphertext")
    args = parser.parse_args()
    if bool(args.ciphertext) != bool(args.gpg_home):
        parser.error("--ciphertext and --gpg-home must be used together")
    try:
        if (not matches(UUID, args.checkpoint_id) or not valid_t0(args.t0)
                or not matches(SHA, args.manifest_sha256)):
            raise Refused("invalid_capture_receipt_pins")
        pins = (args.checkpoint_id, args.t0, args.manifest_sha256)
        if args.ciphertext:
            count = verify_ciphertext(args.ciphertext, args.gpg_home, *pins)
            protection = "openpgp_integrity_verified"
        else:
            count = verify_archive(sys.stdin.buffer, *pins)
            protection = "plaintext_stream_only"
    except (Refused, OSError) as error:
        reason = str(error) if isinstance(error, Refused) else "checkpoint_io_failed"
        print(f"IMBC_CHECKPOINT_ENVELOPE=refused reason={reason}", file=sys.stderr)
        return 1
    print(f"IMBC_CHECKPOINT_ENVELOPE=verified mode={protection} parts={count}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
