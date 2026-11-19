#!/usr/bin/env python3
"""Receive authenticated flat parts on the isolated recovery host; never restore them."""

from contextlib import contextmanager, ExitStack
import ctypes
import errno
import hashlib
import importlib.util
import os
from pathlib import Path
import secrets
import signal
import stat
import sys


spec = importlib.util.spec_from_file_location(
    "checkpoint_contract", Path(__file__).resolve().with_name("verify-release1-checkpoint.py"))
contract = importlib.util.module_from_spec(spec)
spec.loader.exec_module(contract)
Refused = contract.Refused
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
NAMES = {"manifest.json", *contract.REQUIRED, *contract.OPTIONAL.values()}


def require(condition, reason):
    if not condition:
        raise Refused(reason)


def check_acl(fd):
    # Reject extended grants: mode bits alone don't describe Darwin ACLs.
    if sys.platform == "darwin":
        lib = ctypes.CDLL(None, use_errno=True)
        lib.acl_get_fd_np.restype = ctypes.c_void_p
        acl = lib.acl_get_fd_np(fd, 0x100)  # ACL_TYPE_EXTENDED
        if not acl:
            require(ctypes.get_errno() == errno.ENOENT, "receiver_path_permissions")
            return
        acl = ctypes.c_void_p(acl)
        try:
            entry, tag, which = ctypes.c_void_p(), ctypes.c_int(), 0  # ACL_FIRST_ENTRY
            while lib.acl_get_entry(acl, which, ctypes.byref(entry)) == 0:
                require(lib.acl_get_tag_type(entry, ctypes.byref(tag)) == 0 and tag.value == 2,
                        "receiver_path_permissions")  # ACL_EXTENDED_DENY only.
                which = -1  # ACL_NEXT_ENTRY
            require(ctypes.get_errno() == errno.EINVAL, "receiver_path_permissions")
        finally:
            lib.acl_free(acl)
    elif sys.platform == "linux":
        # POSIX access/default ACL or an alternative ACL scheme requires separate handling.
        require(not any("acl" in attr.lower() for attr in os.listxattr(fd)), "receiver_path_permissions")
    else:
        raise Refused("receiver_platform_unsupported")


def check_directory(fd, private):
    facts = os.fstat(fd)
    uid = os.geteuid()
    require(stat.S_ISDIR(facts.st_mode) and
            (facts.st_uid == uid and stat.S_IMODE(facts.st_mode) == 0o700 if private else
             facts.st_uid in (0, uid) and not facts.st_mode & 0o022), "receiver_path_permissions")
    check_acl(fd)


@contextmanager
def open_root(path):
    require(path.anchor == "/" and len(path.parts) > 1 and ".." not in path.parts, "receiver_root_invalid")
    with ExitStack() as stack:
        fd = os.open("/", DIRECTORY)
        stack.callback(os.close, fd)
        check_directory(fd, False)
        for pos, component in enumerate(path.parts[1:], 2):
            fd = os.open(component, DIRECTORY, dir_fd=fd)
            stack.callback(os.close, fd)
            check_directory(fd, pos == len(path.parts))
        yield fd


def rename_new(directory, src, dst):
    # POSIX rename() may replace an existing EMPTY directory. Never fall back to it.
    lib = ctypes.CDLL(None, use_errno=True)
    name, flag = ("renameat2", 1) if sys.platform == "linux" else ("renameatx_np", 4)
    fn = getattr(lib, name, None)
    require(fn is not None, "receiver_atomic_publication_unavailable")
    if fn(directory, os.fsencode(src), directory, os.fsencode(dst), flag) != 0:
        code = ctypes.get_errno()
        if code in (errno.EEXIST, errno.ENOTEMPTY):
            raise Refused("receiver_destination_exists")
        raise Refused("receiver_atomic_publication_failed")


def matches_entry(parent, name, descriptor):
    return os.path.samestat(os.stat(name, dir_fd=parent, follow_symlinks=False), os.fstat(descriptor))


class Receiver:
    def __init__(self, root, rootfd, directory, source, dest, stack):
        self.root, self.rootfd, self.directory = root, rootfd, directory
        self.source, self.dest, self.stack = source, dest, stack
        self.files = {}
        self.published = False

    def create(self, name, size, sha):
        require(name in NAMES and name not in self.files, "receiver_member_invalid")
        fd = os.open(name, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW, 0o600, dir_fd=self.directory)
        file = self.stack.enter_context(os.fdopen(fd, "w+b"))
        self.files[name] = (file, size, sha)
        return file

    def check_file(self, name, file):
        fd = file.fileno()
        m = os.fstat(fd)
        require(stat.S_ISREG(m.st_mode) and stat.S_IMODE(m.st_mode) == 0o600 and m.st_uid == os.geteuid()
                and m.st_nlink == 1 and matches_entry(self.directory, name, fd), "receiver_member_changed")
        check_acl(fd)
        return (m.st_size, m.st_mtime_ns, m.st_ctime_ns)

    def check_location(self, name):
        with open_root(self.root) as current:
            require(os.path.samestat(os.fstat(current), os.fstat(self.rootfd)) and
                    matches_entry(self.rootfd, name, self.directory), "receiver_directory_changed")
        check_directory(self.directory, True)
        require(set(os.listdir(self.directory)) == self.files.keys(), "receiver_directory_changed")

    def publish(self):
        self.check_location(self.source)
        sealed = {}
        for name, (file, size, sha) in self.files.items():
            file.flush()
            os.fsync(file.fileno())
            sealed[name] = self.check_file(name, file)
            file.seek(0)
            require(sealed[name][0] == size and hashlib.file_digest(file, "sha256").hexdigest() == sha,
                    "receiver_stored_bytes_mismatch")
        os.fsync(self.directory)
        self.check_location(self.source)
        require(all(self.check_file(n, f) == sealed[n] for n, (f, _, _) in self.files.items()),
                "receiver_member_changed")
        rename_new(self.rootfd, self.source, self.dest)
        self.published = True
        try:
            os.fsync(self.rootfd)
            self.check_location(self.dest)
            require(all(self.check_file(n, f) == sealed[n] for n, (f, _, _) in self.files.items()),
                    "receiver_member_changed")
        except (OSError, Refused):
            # A complete directory may already be visible; never delete a published result.
            raise Refused("receiver_publication_unconfirmed") from None

    def discard(self):
        # Never recurse, follow links, or delete a name whose inode is not ours.
        try:
            require(matches_entry(self.rootfd, self.source, self.directory), "receiver_cleanup_incomplete")
            complete = True
            for name, (file, _, _) in self.files.items():
                try:
                    if matches_entry(self.directory, name, file.fileno()):
                        if os.fstat(file.fileno()).st_nlink != 1:
                            complete = False  # Cannot remove or account for an external alias.
                        os.unlink(name, dir_fd=self.directory)
                    else:
                        complete = False
                except OSError:
                    complete = False
            require(matches_entry(self.rootfd, self.source, self.directory), "receiver_cleanup_incomplete")
            os.rmdir(self.source, dir_fd=self.rootfd)
            os.fsync(self.rootfd)
            require(complete, "receiver_cleanup_incomplete")
        except OSError:
            raise Refused("receiver_cleanup_incomplete") from None


@contextmanager
def materialize(root, checkpoint_id):
    dest = "checkpoint-" + checkpoint_id  # Derived only from a validated receipt pin, never from tar paths.
    with open_root(root) as rootfd, ExitStack() as stack:
        try:
            os.stat(dest, dir_fd=rootfd, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            raise Refused("receiver_destination_exists")
        source = ".imbc-receive-" + secrets.token_hex(16)
        os.mkdir(source, mode=0o700, dir_fd=rootfd)
        try:
            directory = os.open(source, DIRECTORY, dir_fd=rootfd)
        except OSError:
            # Cannot prove which entry is ours. Leave it for private operator inspection.
            raise Refused("receiver_cleanup_incomplete") from None
        stack.callback(os.close, directory)
        receiver = Receiver(root, rootfd, directory, source, dest, stack)
        try:
            check_directory(directory, True)
            yield receiver
        finally:
            if not receiver.published:
                receiver.discard()


if __name__ == "__main__":
    def interrupted(_signal, _frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, interrupted)
    sys.exit(contract.main(materialize))
