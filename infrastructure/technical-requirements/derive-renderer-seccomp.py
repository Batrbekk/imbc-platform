#!/usr/bin/env python3
"""Derive a stricter OCI seccomp profile for the renderer from a pinned node baseline."""

import argparse
import hashlib
import json
import os
import re
from pathlib import Path


ARCH = {"amd64": "SCMP_ARCH_X86_64", "arm64": "SCMP_ARCH_AARCH64"}
SOCKETS = {"socket", "socketpair"}
# Inbound UDS only: prevent outbound Unix peers as well as direct IP sockets.
# Also remove alternate socket operations and mechanisms to obtain other descriptors.
REMOVE = {
    "socketcall", "io_uring_setup", "io_uring_enter", "io_uring_register",
    "connect", "sendto", "sendmsg", "sendmmsg", "recvmsg", "recvmmsg",
    "pidfd_getfd", "bpf", "ptrace", "process_vm_readv",
    "process_vm_writev", "setns", "unshare",
}
ACTIONS = {"SCMP_ACT_ALLOW", "SCMP_ACT_ERRNO", "SCMP_ACT_KILL_PROCESS", "SCMP_ACT_KILL_THREAD", "SCMP_ACT_KILL", "SCMP_ACT_TRAP"}
COMPARISONS = {
    "SCMP_CMP_EQ", "SCMP_CMP_NE", "SCMP_CMP_LT", "SCMP_CMP_LE", "SCMP_CMP_GE", "SCMP_CMP_GT", "SCMP_CMP_MASKED_EQ",
}
UNIX_FAMILY = {"index": 0, "value": 1, "op": "SCMP_CMP_EQ"}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def unique_object(pairs):
    result = dict(pairs)
    require(len(pairs) == len(result), "repeated OCI JSON key")
    return result


def validate_number(value, maximum):
    return type(value) is int and 0 <= value <= maximum


def err_no(value):
    return validate_number(value, 4095) and value > 0


def check_family(arg, family=1):
    v = arg["value"]
    return {
        "SCMP_CMP_EQ": family == v,
        "SCMP_CMP_NE": family != v,
        "SCMP_CMP_LT": family < v,
        "SCMP_CMP_LE": family <= v,
        "SCMP_CMP_GE": family >= v,
        "SCMP_CMP_GT": family > v,
        "SCMP_CMP_MASKED_EQ": (family & v) == arg.get("valueTwo", 0),
    }[arg["op"]]


def verify_arg(arg):
    require(isinstance(arg, dict), "invalid OCI syscall argument")
    require(set(arg) in ({"index", "op", "value"}, {"index", "op", "value", "valueTwo"}), "unsupported OCI syscall argument layout")
    require(validate_number(arg["index"], 5) and arg["op"] in COMPARISONS, "invalid OCI syscall argument selector")
    require(all(validate_number(arg[field], (1 << 64) - 1) for field in ("value", "valueTwo") if field in arg), "invalid OCI syscall argument value")


def derive(body, expected_sha, platform):
    require(hashlib.sha256(body).hexdigest() == expected_sha, "baseline SHA-256 does not match")
    data = json.loads(body, object_pairs_hook=unique_object)
    require(isinstance(data, dict), "expected an OCI seccomp object")
    need = {"defaultAction", "architectures", "syscalls"}
    require(need <= set(data) <= need | {"defaultErrnoRet", "flags"}, "unsupported OCI seccomp profile layout")
    require(data["architectures"] == [ARCH[platform]], "baseline must target only the renderer's native ABI")
    require(data["defaultAction"] == "SCMP_ACT_ERRNO", "expected deny by default OCI seccomp profile")
    require("defaultErrnoRet" not in data or err_no(data["defaultErrnoRet"]), "invalid default errno")
    flags = data.get("flags", [])
    require(isinstance(flags, list) and all(flag in ("SECCOMP_FILTER_FLAG_LOG", "SECCOMP_FILTER_FLAG_SPEC_ALLOW") for flag in flags), "unsupported baseline seccomp flag")
    require(isinstance(data["syscalls"], list) and data["syscalls"], "empty OCI syscall policy")

    rules = []
    unix_supported = set()
    for rule in data["syscalls"]:
        fields = {"names", "action"}
        require(isinstance(rule, dict) and fields <= set(rule) <= fields | {"errnoRet", "args"}, "unsupported OCI syscall rule layout")
        names = rule["names"]
        require(isinstance(names, list) and names and all(isinstance(n, str) and re.fullmatch(r"[a-zA-Z0-9_]+", n) for n in names), "invalid OCI syscall name")
        require(len(set(names)) == len(names) and rule["action"] in ACTIONS, "unsupported OCI syscall rule")
        require("errnoRet" not in rule or (rule["action"] == "SCMP_ACT_ERRNO" and err_no(rule["errnoRet"])), "invalid OCI syscall errno")
        args = rule.get("args", [])
        require(isinstance(args, list), "expected OCI argument list")
        for arg in args:
            verify_arg(arg)
        require(len({arg["index"] for arg in args}) == len(args), "ambiguous duplicate OCI argument index")
        if rule["action"] != "SCMP_ACT_ALLOW":
            rules.append(rule)
            continue
        remaining = [name for name in names if name not in SOCKETS | REMOVE]
        if remaining:
            rules.append({**rule, "names": remaining})
        sockets = [name for name in names if name in SOCKETS]
        if sockets and all(check_family(arg) for arg in args if arg["index"] == 0):
            tightened = [arg for arg in args if arg["index"] != 0] + [UNIX_FAMILY]
            rules.append({**rule, "names": sockets, "args": tightened})
            unix_supported.update(sockets)

    require(unix_supported == SOCKETS, "baseline lacks Unix socket or socketpair support")
    return (json.dumps({**data, "syscalls": rules}, indent=2, sort_keys=True) + "\n").encode()


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--platform", required=True, choices=ARCH)
    cli.add_argument("--baseline-sha256", required=True)
    cli.add_argument("baseline", type=Path)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    try:
        result = derive(args.baseline.read_bytes(), args.baseline_sha256, args.platform)
        with os.fdopen(os.open(args.output, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644), "wb") as file:
            file.write(result)
        print("renderer_profile_sha256=" + hashlib.sha256(result).hexdigest())
    except (OSError, ValueError, TypeError) as error:
        cli.exit(1, f"renderer profile refused: {error}\n")


if __name__ == "__main__":
    main()
