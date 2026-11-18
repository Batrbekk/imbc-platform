import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import unittest


spec = importlib.util.spec_from_file_location("renderer_seccomp", Path(__file__).with_name("derive-renderer-seccomp.py"))
profile = importlib.util.module_from_spec(spec)
spec.loader.exec_module(profile)


def rule(names, args=(), action="SCMP_ACT_ALLOW"):
    return {"names": names.split(), "action": action, "args": list(args)}


def arg(index, value, op="SCMP_CMP_EQ", **more):
    return {"index": index, "value": value, "op": op, **more}


BASE = {
    "defaultAction": "SCMP_ACT_ERRNO",
    "defaultErrnoRet": 1,
    "architectures": ["SCMP_ARCH_X86_64"],
    "syscalls": [
        rule("exit read write socket socketpair"),
        rule("socket", (arg(0, 2),)),
        rule("socket", (arg(0, 1, "SCMP_CMP_MASKED_EQ", valueTwo=1), arg(1, 1))),
        rule("io_uring_setup io_uring_enter io_uring_register recvmsg socketcall pidfd_getfd recvmmsg"),
        rule("connect sendto sendmsg sendmmsg process_vm_readv setns fchmod"),
        rule("mount", action="SCMP_ACT_KILL_PROCESS"),
        rule("socket", (arg(0, 10),), action="SCMP_ACT_ERRNO"),
    ],
}


def derive(data, platform="amd64"):
    raw = json.dumps(data).encode()
    return json.loads(profile.derive(raw, hashlib.sha256(raw).hexdigest(), platform))


class RendererProfileTest(unittest.TestCase):
    def test_preserves_baseline_denials_and_only_narrows_allowed_syscalls(self):
        tightened = derive(BASE)
        self.assertEqual(tightened["defaultAction"], "SCMP_ACT_ERRNO")
        self.assertEqual(tightened["defaultErrnoRet"], 1)
        self.assertEqual(tightened["syscalls"], [
            rule("exit read write"),
            rule("socket socketpair", (arg(0, 1),)),
            rule("socket", (arg(1, 1), arg(0, 1))),
            rule("fchmod"),
            rule("mount", action="SCMP_ACT_KILL_PROCESS"),
            rule("socket", (arg(0, 10),), action="SCMP_ACT_ERRNO"),
        ])

    def test_rejects_changed_baseline_instead_of_locking_current_bytes(self):
        raw = json.dumps(BASE).encode()
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            profile.derive(raw + b"\n", hashlib.sha256(raw).hexdigest(), "amd64")

    def test_native_abis_only_and_no_untrusted_notify_or_default_allow(self):
        with self.assertRaisesRegex(ValueError, "native ABI"):
            derive(BASE, "arm64")
        for delta, message in (
            ({"architectures": ["SCMP_ARCH_X86_64", "SCMP_ARCH_X32"]}, "native ABI"),
            ({"defaultAction": "SCMP_ACT_ALLOW"}, "deny by default"),
            ({"listenerPath": "/not-required"}, "unsupported OCI"),
            ({"syscalls": [rule("socket", action="SCMP_ACT_NOTIFY")]}, "unsupported OCI syscall"),
        ):
            with self.subTest(delta=delta), self.assertRaisesRegex(ValueError, message):
                derive({**BASE, **delta})
        arm = {**BASE, "architectures": ["SCMP_ARCH_AARCH64"]}
        self.assertEqual(derive(arm, "arm64")["architectures"], ["SCMP_ARCH_AARCH64"])

    def test_source_that_cannot_select_unix_is_refused(self):
        data = copy.deepcopy(BASE)
        data["syscalls"] = [rule("socket socketpair", (arg(0, 1, "SCMP_CMP_NE"),))]
        with self.assertRaisesRegex(ValueError, "lacks Unix socket"):
            derive(data)
        data["syscalls"] = [rule("socket socketpair", (arg(0, 1), arg(0, 3)))]
        with self.assertRaisesRegex(ValueError, "duplicate OCI argument index"):
            derive(data)


if __name__ == "__main__":
    unittest.main()
