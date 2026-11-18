#!/usr/bin/env python3
"""Manage only the persistent systemd start condition for the Azure dev K3s unit."""

import argparse
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
import tempfile

UNIT = 'k3s.service'
SYSTEM_DIR = Path('/etc/systemd/system')
DROP_DIR = UNIT + '.d'
DROP = '99-imbc-release1-hold.conf'
PERMIT = str(SYSTEM_DIR / DROP_DIR / '.imbc-release1-start-permit')
TEST = '/usr/bin/test'
LOCK = Path('/run/imbc-deploy.lock')
BUS_PATH = '/org/freedesktop/systemd1/unit/k3s_2eservice'
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C'}
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
READ_ONLY = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
UUID = r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
CAP = 65536
PROPERTIES = ('LoadState', 'FragmentPath', 'DropInPaths', 'NeedDaemonReload', 'KillMode',
              'Restart', 'RestartForceExitStatus', 'UnitFileState', 'ActiveState', 'SubState',
              'MainPID', 'ControlPID', 'InvocationID', 'Job', 'ConditionResult')


class Refused(Exception):
    """Reason codes never contain values from the host."""


def require(check, reason):
    if not check:
        raise Refused(reason)


def command(*args):
    call = subprocess.run(args, stdin=subprocess.DEVNULL, env=ENV, cwd='/',
                          capture_output=True, timeout=15, check=True)
    require(len(call.stdout) <= CAP, 'systemd_output_shape')
    return call.stdout


def systemctl(*args):
    return command('/usr/bin/systemctl', *args)


def properties():
    rows = [line.split('=', 1) for line in systemctl('show', '--all', '--no-pager',
            '--property=' + ','.join(PROPERTIES), '--', UNIT).decode('ascii').splitlines()]
    values = dict(rows)
    require(len(rows) == len(PROPERTIES) and set(values) == set(PROPERTIES), 'systemd_output_shape')
    require(values['LoadState'] == 'loaded' and values['FragmentPath'] == str(SYSTEM_DIR / UNIT)
            and values['KillMode'] == 'process' and values['UnitFileState'] == 'enabled'
            and not values['RestartForceExitStatus'], 'unexpected_k3s_service')
    return values


def bus_property(interface, name, expected_type):
    answer = json.loads(command('/usr/bin/busctl', '--json=short', 'get-property',
                'org.freedesktop.systemd1', BUS_PATH, 'org.freedesktop.systemd1.' + interface, name))
    require(answer['type'] == expected_type, 'systemd_property_type_unverified')
    return answer['data']


def checked_dir(fd):
    meta = os.fstat(fd)
    require(meta.st_uid == 0 and not meta.st_mode & 0o022, 'unsafe_systemd_directory')
    return fd


def mount_id(fd):
    lines = Path(f'/proc/self/fdinfo/{fd}').read_text(encoding='ascii').splitlines()
    values = [line.partition(':')[2].strip() for line in lines if line.startswith('mnt_id:')]
    require(len(values) == 1 and values[0].isdecimal(), 'systemd_mount_identity_unverified')
    return values[0]


def require_root_mount(fd, expected):
    require(mount_id(fd) == expected, 'systemd_path_is_not_on_root_mount')
    return fd


def stack_fd(stack, name, flags, *, dir_fd=None):
    fd = os.open(name, flags, dir_fd=dir_fd)
    stack.callback(os.close, fd)
    return fd


def unit_dir(stack):
    fd = checked_dir(stack_fd(stack, '/', DIRECTORY))
    manager_ns = Path('/proc/1/ns/mnt').stat()
    self_ns = Path('/proc/self/ns/mnt').stat()
    manager_root = Path('/proc/1/root').stat()
    this_root = os.fstat(fd)
    require((manager_ns.st_dev, manager_ns.st_ino) == (self_ns.st_dev, self_ns.st_ino)
            and (manager_root.st_dev, manager_root.st_ino) == (this_root.st_dev, this_root.st_ino),
            'systemd_root_namespace_unverified')
    root_mount = mount_id(fd)
    for component in SYSTEM_DIR.parts[1:]:
        fd = checked_dir(stack_fd(stack, component, DIRECTORY, dir_fd=fd))
        require_root_mount(fd, root_mount)
    return fd, root_mount


def private_read(dir_fd, name, root_mount, mode=None):
    fd = os.open(name, READ_ONLY, dir_fd=dir_fd)
    with os.fdopen(fd, 'rb') as stream:
        require_root_mount(stream.fileno(), root_mount)
        before = os.fstat(stream.fileno())
        require(stat.S_ISREG(before.st_mode) and before.st_uid == 0 and before.st_nlink == 1
                and not before.st_mode & 0o022 and 0 < before.st_size <= CAP
                and (mode is None or stat.S_IMODE(before.st_mode) == mode), 'unsafe_systemd_file')
        payload = stream.read(CAP + 1)
        after = os.fstat(stream.fileno())
        require(len(payload) == before.st_size and (before.st_mtime_ns, before.st_ctime_ns)
                == (after.st_mtime_ns, after.st_ctime_ns), 'systemd_file_changed')
        return payload


def release_lock():
    # fd 9 must itself hold the exclusive FLOCK, not merely refer to its path.
    actual = os.fstat(9)
    expected = LOCK.lstat()
    require(stat.S_ISREG(actual.st_mode) and stat.S_ISREG(expected.st_mode)
            and actual.st_uid == 0 and stat.S_IMODE(actual.st_mode) == 0o600 and actual.st_nlink == 1
            and (actual.st_dev, actual.st_ino) == (expected.st_dev, expected.st_ino), 'wrong_operator_lock')
    expected_key = os.major(actual.st_dev), os.minor(actual.st_dev), actual.st_ino
    for line in Path('/proc/self/fdinfo/9').read_text(encoding='ascii').splitlines():
        parts = line.split()
        if (len(parts) == 9 and parts[0] == 'lock:' and parts[2:5] == ['FLOCK', 'ADVISORY', 'WRITE']
                and parts[-2:] == ['0', 'EOF']):
            major, minor, inode = parts[6].split(':')
            if (int(major, 16), int(minor, 16), int(inode)) == expected_key:
                return
    raise Refused('exclusive_operator_lock_required')


def activation_hold_content(operation):
    return ('# IMBC Release 1 operation ' + operation +
            '\n[Unit]\nConditionPathExists=' + PERMIT + '\n[Service]\nRestart=no\n'
            'ExecCondition=' + TEST + ' -e ' + PERMIT + '\n').encode('ascii')


def drop_dir(stack, parent, root_mount):
    try:
        handle = checked_dir(stack_fd(stack, DROP_DIR, DIRECTORY, dir_fd=parent))
    except FileNotFoundError:
        return None
    require_root_mount(handle, root_mount)
    require(set(os.listdir(handle)).issubset({DROP}), 'unexpected_systemd_dropin_or_permit')
    return handle


def read_drop(dir_fd, root_mount):
    if dir_fd is not None and DROP in os.listdir(dir_fd):
        return private_read(dir_fd, DROP, root_mount, 0o600)
    return None


def verify(expected_drop, unit_sha, parent, root_mount, stack):
    require(hashlib.sha256(private_read(parent, UNIT, root_mount)).hexdigest() == unit_sha,
            'k3s_unit_hash_changed')
    directory = drop_dir(stack, parent, root_mount)
    require(read_drop(directory, root_mount) == expected_drop, 'hold_content_mismatch')
    props = properties()
    applied = [] if expected_drop is None else [str(SYSTEM_DIR / DROP_DIR / DROP)]
    require(props['NeedDaemonReload'] == 'no' and props['DropInPaths'].split() == applied,
            'unexpected_effective_dropins')
    require(props['Restart'] == ('always' if expected_drop is None else 'no'),
            'unexpected_effective_restart')
    actual = bus_property('Unit', 'Conditions', 'a(sbbsi)')
    require(type(actual) is list and all(type(c) is list and len(c) == 5 and type(c[4]) is int
                and c[4] in (-1, 0, 1) for c in actual), 'systemd_conditions_shape')
    checks = [c[:4] for c in actual]
    expected = [] if expected_drop is None else [['ConditionPathExists', False, False, PERMIT]]
    require(checks == expected, 'unexpected_effective_conditions')
    commands = bus_property('Service', 'ExecCondition', 'a(sasbttttuii)')
    require(type(commands) is list and all(type(c) is list and len(c) == 10
                and type(c[2]) is bool for c in commands), 'systemd_exec_condition_shape')
    expected = [] if expected_drop is None else [[TEST, [TEST, '-e', PERMIT], False]]
    require([c[:3] for c in commands] == expected, 'unexpected_effective_exec_condition')
    for name, value_type, default in (
        ('SuccessExitStatus', '(aiai)', [[], []]), ('ExecStopPost', 'a(sasbttttuii)', []),
        ('RootDirectory', 's', ''), ('RootImage', 's', ''), ('BindPaths', 'a(ssbt)', []),
        ('BindReadOnlyPaths', 'a(ssbt)', []), ('TemporaryFileSystem', 'a(ss)', []),
    ):
        require(bus_property('Service', name, value_type) == default, 'unexpected_service_override')
    require(properties() == props, 'systemd_state_changed_during_verification')
    return directory, props


def stable(props):
    if props['Job'] or props['ControlPID'] != '0':
        return False
    state = props['ActiveState'], props['SubState']
    if state == ('active', 'running'):
        return (props['MainPID'].isdigit() and int(props['MainPID']) > 1
                and re.fullmatch('[a-f0-9]{32}', props['InvocationID']) is not None
                and int(props['InvocationID'], 16) != 0)
    return state in (('inactive', 'dead'), ('failed', 'failed')) and props['MainPID'] == '0'


def atomic_arm(directory, data, root_mount):
    # A killed process leaves an unknown partial (never misread as an absent hold).
    fd, temp = tempfile.mkstemp(prefix='.imbc-release1-hold-part-', dir=SYSTEM_DIR / DROP_DIR)
    with os.fdopen(fd, 'wb') as stream:
        require_root_mount(stream.fileno(), root_mount)
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    temp_name = Path(temp).name
    os.link(temp_name, DROP, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
    os.fsync(directory)
    os.unlink(temp_name, dir_fd=directory)
    os.fsync(directory)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('status', 'arm', 'disarm'))
    parser.add_argument('--unit-sha256', required=True)
    parser.add_argument('--operation-id', required=True)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        require(sys.platform == 'linux' and os.geteuid() == 0 and
                socket.gethostname().partition('.')[0] == 'imbc-dev', 'wrong_host_or_user')
        require(re.fullmatch(UUID, args.operation_id) and re.fullmatch('[a-f0-9]{64}', args.unit_sha256),
                'invalid_identity')
        if args.action != 'status':
            release_lock()
        with ExitStack() as stack:
            parent, root_mount = unit_dir(stack)
            data = activation_hold_content(args.operation_id)
            if args.action == 'status':
                present = read_drop(drop_dir(stack, parent, root_mount), root_mount)
                require(present in (None, data), 'wrong_window_or_dropin')
                _, state = verify(present, args.unit_sha256, parent, root_mount, stack)
                require(stable(state), 'k3s_not_in_stable_systemd_state')
            elif args.action == 'arm':
                directory, before = verify(None, args.unit_sha256, parent, root_mount, stack)
                require(stable(before) and before['ActiveState'] == 'active', 'active_k3s_identity_required')
                if directory is None:
                    os.mkdir(DROP_DIR, mode=0o700, dir_fd=parent)
                    os.fsync(parent)
                    directory = checked_dir(stack_fd(stack, DROP_DIR, DIRECTORY, dir_fd=parent))
                    require_root_mount(directory, root_mount)
                release_lock()
                atomic_arm(directory, data, root_mount)
                systemctl('daemon-reload')
                _, state = verify(data, args.unit_sha256, parent, root_mount, stack)
                require(all(state[k] == before[k] for k in
                            ('ActiveState','SubState','MainPID','ControlPID','InvocationID'))
                        and not state['Job'], 'k3s_changed_while_arming')
                present = data
            else:
                directory, before = verify(data, args.unit_sha256, parent, root_mount, stack)
                require(stable(before) and before['ActiveState'] == 'inactive', 'inactive_k3s_required')
                release_lock()
                os.unlink(DROP, dir_fd=directory)
                os.fsync(directory)
                systemctl('daemon-reload')
                _, state = verify(None, args.unit_sha256, parent, root_mount, stack)
                require(stable(state) and state['ActiveState'] == 'inactive',
                        'unexpected_activation_while_disarming')
                present = None
        print('IMBC_K3S_UNIT_HOLD=' + ('armed' if present is not None else 'absent')
              + ' systemd_state=' + state['ActiveState'] + ' stop_or_start_issued=false')
        return 0
    except Refused as exc:
        print('IMBC_K3S_UNIT_HOLD=refused reason=' + str(exc))
    except (OSError, UnicodeError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        print('IMBC_K3S_UNIT_HOLD=refused reason=systemd_or_filesystem_unverified')
    return 1


if __name__ == '__main__':
    sys.exit(main())
