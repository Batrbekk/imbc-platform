#!/usr/bin/env python3
"""Seal already captured Release 1 parts; never acquire a fence or read live services."""

import argparse
from contextlib import ExitStack
import hashlib
import hmac
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tarfile


# Use the receiver's manifest contract; receiver authentication remains a separate operation.
contract_path = Path(__file__).with_name("verify-release1-checkpoint.py")
spec = importlib.util.spec_from_file_location("checkpoint_contract", contract_path)
contract = importlib.util.module_from_spec(spec)
spec.loader.exec_module(contract)

Refused = contract.Refused
PARTIAL_CIPHER = ".checkpoint.gpg.part"
CIPHER = "checkpoint.gpg"
PARTIAL_RECEIPT = ".transport-receipt.json.part"
RECEIPT = "transport-receipt.json"


def check(condition, code):
    if not condition:
        raise Refused(code)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=True, separators=(",", ":"), sort_keys=True) + "\n").encode("ascii")


def private_directory(path, stack):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    stack.callback(os.close, fd)
    opened = os.fstat(fd)
    check(opened.st_uid == os.geteuid() and stat.S_IMODE(opened.st_mode) == 0o700, "directory_not_private")
    return fd


def private_file(path, stack, dir_fd=None):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dir_fd)
    file = stack.enter_context(os.fdopen(fd, "rb"))
    opened = os.fstat(fd)
    check(stat.S_ISREG(opened.st_mode) and opened.st_uid == os.geteuid()
          and stat.S_IMODE(opened.st_mode) in (0o400, 0o600)
          and opened.st_nlink == 1, "input_not_private_regular")
    return file, opened


def read_plan(path, expected):
    check(contract.matches(contract.SHA, expected), "approval_pin_invalid")
    with ExitStack() as stack:
        file, before = private_file(path, stack)
        check(0 < before.st_size <= contract.MAX_MANIFEST, "approval_size")
        raw = file.read(contract.MAX_MANIFEST + 1)
        check(len(raw) == before.st_size and hmac.compare_digest(digest(raw), expected), "approval_pin_mismatch")
    try:
        plan = json.loads(raw.decode("utf-8"), object_pairs_hook=contract.unique_object)
    except (ValueError, RecursionError):
        raise Refused("invalid_approval_json") from None
    contract.fields(plan, ("version", "checkpoint_id", "t0", "source", "recovery", "parts",
                           "recipient_primary_fingerprint"), "invalid_approval_fields")
    recipient = plan.pop("recipient_primary_fingerprint")
    check(isinstance(recipient, str) and recipient.isascii()
          and contract.FINGERPRINT.fullmatch(recipient.encode("ascii")), "invalid_approval_recipient")
    checkpoint_id, t0 = plan["checkpoint_id"], plan["t0"]
    check(contract.matches(contract.UUID, checkpoint_id) and contract.valid_t0(t0), "invalid_approval_t0")
    try:
        manifest = json_bytes(plan)
    except (ValueError, RecursionError):
        raise Refused("invalid_approval_json") from None
    manifest_sha = digest(manifest)
    check(len(manifest) <= contract.MAX_MANIFEST, "manifest_size")
    parts = contract.parse_manifest(manifest, checkpoint_id, t0, manifest_sha)
    return checkpoint_id, t0, manifest, manifest_sha, recipient.upper(), parts


def quiet_gpg(options):
    result = subprocess.run(options, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                            timeout=30, check=False)
    check(result.returncode == 0 and len(result.stdout) <= 256 * 1024, "gpg_keyring_check_failed")
    return [line.split(b":") for line in result.stdout.splitlines()]


def check_gpg_home(home):
    with ExitStack() as stack:
        directory = private_directory(home, stack)
        entries = set(os.listdir(directory))
        check("secring.gpg" not in entries, "gpg_keyring_contains_secret_key")
        if "private-keys-v1.d" in entries:
            secret_dir = os.open("private-keys-v1.d", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            stack.callback(os.close, secret_dir)
            check(not os.listdir(secret_dir), "gpg_keyring_contains_secret_key")


def gpg_recipient(home, fingerprint):
    check_gpg_home(home)
    cmd = ["gpg", "--no-options", "--homedir", str(home.absolute()), "--batch", "--no-tty",
           "--disable-dirmngr", "--no-auto-key-locate", "--no-auto-key-retrieve", "--no-auto-key-import",
           "--no-auto-check-trustdb", "--no-encrypt-to", "--no-default-recipient"]
    if any(row[0] in (b"sec", b"ssb") for row in quiet_gpg([*cmd, "--with-colons", "--list-secret-keys"])):
        raise Refused("gpg_keyring_contains_secret_key")
    rows = quiet_gpg([*cmd, "--with-colons", "--fixed-list-mode", "--fingerprint", "--list-keys", fingerprint])
    primaries = [index for index, row in enumerate(rows) if row[0] == b"pub"]
    check(len(primaries) == 1 and primaries[0] + 1 < len(rows), "gpg_primary_recipient_not_found")
    fpr = rows[primaries[0] + 1]
    check(len(fpr) >= 10 and fpr[0] == b"fpr" and hmac.compare_digest(fpr[9], fingerprint.encode("ascii")),
          "gpg_primary_recipient_not_found")
    check_gpg_home(home)
    # Trust is the externally approved full fingerprint, not a UID or network key lookup.
    return [*cmd, "--trust-model", "always", "--compress-algo", "none", "--force-mdc",
            "--recipient", fingerprint, "--encrypt"]


def tar_header(name, length):
    info = tarfile.TarInfo(name)
    info.mode = 0o600
    info.size = length
    return info.tobuf(format=tarfile.USTAR_FORMAT)


def write_all(fd, data):
    pending = memoryview(data)
    while pending:
        count = os.write(fd, pending)
        check(count > 0, "gpg_pipe_short_write")
        pending = pending[count:]


def identity(meta):
    return meta.st_dev, meta.st_ino, meta.st_size, meta.st_mtime_ns, meta.st_ctime_ns


def stream_archive(fd, manifest, opened):
    write_all(fd, tar_header("manifest.json", len(manifest)))
    write_all(fd, manifest)
    write_all(fd, b"\0" * (-len(manifest) % contract.BLOCK))
    for part, item, before in opened:
        size = part["bytes"]
        write_all(fd, tar_header(part["name"], size))
        left = size
        checksum = hashlib.sha256()
        while left:
            data = item.read(min(left, contract.CHUNK))
            check(data, "part_bytes_mismatch")
            write_all(fd, data)
            checksum.update(data)
            left -= len(data)
        check(not item.read(1) and identity(os.fstat(item.fileno())) == identity(before), "part_bytes_mismatch")
        check(hmac.compare_digest(checksum.hexdigest(), part["sha256"]), "part_digest_mismatch")
        write_all(fd, b"\0" * (-size % contract.BLOCK))
    write_all(fd, b"\0" * (2 * contract.BLOCK))


def create_file(output, name):
    return os.fdopen(os.open(name, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW, 0o600, dir_fd=output), "w+b")


def seal(output, command, manifest, opened):
    with create_file(output, PARTIAL_CIPHER) as cipher:
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=cipher, stderr=subprocess.DEVNULL, bufsize=0) as gpg:
            try:
                stream_archive(gpg.stdin.fileno(), manifest, opened)
                gpg.stdin.close()
                check(gpg.wait() == 0, "gpg_encrypt_failed")
            except BaseException:
                gpg.kill()
                raise
        os.fsync(cipher.fileno())
        before = os.fstat(cipher.fileno())
        check(0 < before.st_size <= contract.MAX_CIPHERTEXT, "ciphertext_size")
        cipher.seek(0)
        check(cipher.read(1) in (b"\xc1", b"\x84", b"\x85", b"\x86"), "not_binary_public_key_ciphertext")
        cipher.seek(0)
        checksum = hashlib.sha256()
        left = before.st_size
        while left:
            chunk = cipher.read(min(left, contract.CHUNK))
            check(chunk, "incomplete_ciphertext")
            checksum.update(chunk)
            left -= len(chunk)
        check(not cipher.read(1) and identity(os.fstat(cipher.fileno())) == identity(before), "incomplete_ciphertext")
        return before.st_size, checksum.hexdigest()


def verify_part_inventory(directory, opened):
    check(set(os.listdir(directory)) == {part["name"] for part, _, _ in opened}, "part_inventory_mismatch")
    for part, _, before in opened:
        now = os.stat(part["name"], dir_fd=directory, follow_symlinks=False)
        check(identity(now) == identity(before), "part_identity_mismatch")


def run(args):
    checkpoint_id, t0, manifest, manifest_sha, receiver, parts = read_plan(args.approval, args.approval_sha256)
    with ExitStack() as stack:
        source = private_directory(args.parts, stack)
        check(set(os.listdir(source)) == {part["name"] for part in parts}, "part_inventory_mismatch")
        opened = []
        for part in parts:
            file, before = private_file(part["name"], stack, source)
            check(before.st_size == part["bytes"], "part_bytes_mismatch")
            opened.append((part, file, before))
        command = gpg_recipient(args.gpg_home, receiver)
        name = args.output.name
        check(name not in ("", ".", ".."), "invalid_output_path")
        parent = private_directory(args.output.parent, stack)
        os.mkdir(name, 0o700, dir_fd=parent)
        out = None
        try:
            out = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
            size, cipher_sha = seal(out, command, manifest, opened)
            verify_part_inventory(source, opened)
            with create_file(out, PARTIAL_RECEIPT) as file:
                file.write(json_bytes({
                    "version": 1, "kind": "imbc-checkpoint-transport", "checkpoint_id": checkpoint_id, "t0": t0,
                    "manifest_sha256": manifest_sha, "ciphertext_bytes": size, "ciphertext_sha256": cipher_sha,
                    "recipient_primary_fingerprint": receiver, "capture_approval_sha256": args.approval_sha256,
                    "part_count": len(parts), "point_in_time_verified": False, "restore_verified": False,
                }))
                file.flush()
                os.fsync(file.fileno())
            os.rename(PARTIAL_CIPHER, CIPHER, src_dir_fd=out, dst_dir_fd=out)
            os.fsync(out)
            os.fsync(parent)
            # The final receipt is the publication marker; its ciphertext was already synced.
            os.rename(PARTIAL_RECEIPT, RECEIPT, src_dir_fd=out, dst_dir_fd=out)
            os.fsync(out)
        except BaseException:
            if out is not None:
                for temporary in (RECEIPT, PARTIAL_RECEIPT, CIPHER, PARTIAL_CIPHER):
                    try:
                        os.unlink(temporary, dir_fd=out)
                    except OSError:
                        pass
                try:
                    os.fsync(out)
                except OSError:
                    pass
            try:
                os.rmdir(name, dir_fd=parent)
                os.fsync(parent)
            except OSError:
                pass
            raise
        finally:
            if out is not None:
                os.close(out)


class Arguments(argparse.ArgumentParser):
    def error(self, _):
        self.exit(2, "IMBC_CHECKPOINT_SEAL=refused reason=invalid_arguments\n")


def main():
    cli = Arguments(description=__doc__, allow_abbrev=False)
    cli.add_argument("--parts", type=Path, required=True, help="private directory with only the already captured parts")
    cli.add_argument("--approval", type=Path, required=True, help="private manual capture approval")
    cli.add_argument("--approval-sha256", required=True, help="independent SHA-256 of the approved exact JSON bytes")
    cli.add_argument("--gpg-home", type=Path, required=True, help="dedicated private public-key-only GnuPG directory")
    cli.add_argument("--output", type=Path, required=True, help="new directory under an existing private directory")
    args = cli.parse_args()
    os.umask(0o077)
    try:
        run(args)
    except KeyboardInterrupt:
        print("IMBC_CHECKPOINT_SEAL=refused reason=interrupted", file=sys.stderr)
        return 130
    except (OSError, Refused, subprocess.TimeoutExpired) as error:
        code = str(error) if isinstance(error, Refused) else "private_io_or_gpg_failed"
        print(f"IMBC_CHECKPOINT_SEAL=refused reason={code}", file=sys.stderr)
        return 1
    print("IMBC_CHECKPOINT_SEAL=sealed_transport_only")
    return 0


if __name__ == "__main__":
    sys.exit(main())
