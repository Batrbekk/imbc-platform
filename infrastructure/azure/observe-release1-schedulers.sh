#!/usr/bin/env bash
# Metadata only, for the current Azure dev host. Does not establish a writer fence.
set +x
set -Eeuo pipefail
export LC_ALL=C
[[ "$EUID" == 0 && "$(hostname -s)" == imbc-dev ]]

exec python3 - <<'PY'
from collections import Counter
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

stage = 'host'
boot_path = Path('/proc/sys/kernel/random/boot_id')
app = Path('/home/imbc/imbc-platform')
kubeconfig = Path('/etc/rancher/k3s/k3s.yaml')
kube_server = 'https://127.0.0.1:6443'
kube = ['k3s', 'kubectl', '--kubeconfig=' + str(kubeconfig), '--request-timeout=8s']
deploy_code = re.compile(rb'imbc-deploy|vm-deploy\.sh|(?:imbc-platform/)?infrastructure/azure/deploy\.sh|file-cutover', re.I)
deploy_name = re.compile(rb'imbc|actions[.-]runner|gitlab[.-]runner|vm-deploy|deploy-dev', re.I)
unit_shape = re.compile(r'[A-Za-z0-9_@.\\:\-]+\.(?:service|timer)')


def require(value):
    if not value:
        raise ValueError('unexpected metadata')


def read(argv, size=512 * 1024, timeout=9):
    answer = subprocess.run(argv, capture_output=True, check=True, timeout=timeout).stdout
    require(len(answer) <= size)
    return answer


def sysctl(*args):
    return read(['systemctl', *args])


def members_of_kind(output, suffix):
    units = []
    for row in output.decode('ascii').splitlines():
        if not row.strip():
            continue
        first = row.split()[0]
        require(unit_shape.fullmatch(first) and first.endswith(suffix))
        units.append(first)
    require(len(units) == len(set(units)) <= 256)
    return units


def props(unit, fields):
    require(unit_shape.fullmatch(unit))
    properties = sysctl('show', '--all', '--no-pager', '--property=' + ','.join(fields), '--', unit)
    result = {}
    for row in properties.splitlines():
        key, equals, value = row.partition(b'=')
        require(equals and key not in result)
        result[key] = value
    require(set(result) == {f.encode() for f in fields})
    return result


def live_marker():
    marks = [(app / name).read_text().strip() for name in ('.deployed-source-commit', '.deployed-revision')
             if (app / name).is_file()]
    require(marks and set(marks) == {'335ef02ba5ce1436a3e184c8f20729a08a9f3707'})
    return marks[0]


def cron_counts():
    sources = [Path('/etc/crontab'), Path('/var/spool/cron/crontabs/root'), Path('/var/spool/cron/crontabs/imbc')]
    cron_d = Path('/etc/cron.d')
    if cron_d.is_dir():
        sources += [p for p in cron_d.iterdir() if re.fullmatch('[A-Za-z0-9_-]+', p.name)]
    require(len(sources) <= 80)
    found = 0
    matches = 0
    not_regular = 0
    for file in sources:
        try:
            descriptor = os.open(file, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
        except FileNotFoundError:
            continue
        except OSError:
            not_regular += 1
            continue
        with os.fdopen(descriptor, 'rb') as reader:
            info = os.fstat(reader.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size > 64 * 1024:
                not_regular += 1
                continue
            found += 1
            matches += sum(bool(deploy_code.search(line)) for line in reader.read(64 * 1024).splitlines()
                           if line.strip() and not line.lstrip().startswith(b'#'))
    return dict(regular_sources=found, direct_deploy_entries=matches, unclassified_sources=not_regular)


def lock_metadata():
    dest = Path('/run/imbc-deploy.lock')
    try:
        facts = dest.lstat()
    except FileNotFoundError:
        return dict(state='absent', matching_kernel_locks=0)
    if not stat.S_ISREG(facts.st_mode) or facts.st_uid != 0 or facts.st_nlink != 1:
        return dict(state='unclassified', matching_kernel_locks=None)
    matches = 0
    for row in Path('/proc/locks').read_text(encoding='ascii').splitlines():
        for piece in row.split():
            if re.fullmatch('[a-f0-9]+:[a-f0-9]+:[0-9]+', piece):
                a, b, i = piece.split(':')
                matches += (int(a, 16), int(b, 16), int(i)) == (os.major(facts.st_dev), os.minor(facts.st_dev), facts.st_ino)
    return dict(state='present', matching_kernel_locks=matches,
                owner_only=stat.S_IMODE(facts.st_mode) == 0o600)


def kubeconfig_identity():
    facts = kubeconfig.lstat()
    require(kubeconfig.resolve(strict=True) == kubeconfig and stat.S_ISREG(facts.st_mode)
            and facts.st_uid == 0 and not facts.st_mode & 0o022)
    return (facts.st_dev, facts.st_ino, facts.st_mode, facts.st_mtime_ns, facts.st_ctime_ns)


def k3s_counts():
    k3s = {}
    for unit in ('k3s.service', 'k3s-agent.service', 'rke2-server.service', 'rke2-agent.service'):
        value = props(unit, ('LoadState', 'ActiveState', 'UnitFileState'))
        if value[b'LoadState'] == b'not-found':
            continue
        fields = {k.decode(): v.decode() for k, v in value.items()}
        require(all(re.fullmatch('[a-z-]+', v) for v in fields.values()))
        k3s[unit] = fields
    config_facts = kubeconfig_identity()
    selected = json.loads(read(kube + ['config', 'view', '--minify', '-o', 'json']))
    cluster, = selected['clusters']
    user, = selected['users']
    config = cluster['cluster']
    require(config.get('server') == kube_server and config.get('certificate-authority-data')
            and not any(config.get(k) for k in ('insecure-skip-tls-verify', 'proxy-url', 'tls-server-name'))
            and not any(user['user'].get(k) for k in ('exec', 'auth-provider')))
    local_api = kube + ['--server=' + kube_server, '--insecure-skip-tls-verify=false']
    inventory = Counter()
    for resource, kind in (('deployments', 'Deployment'), ('statefulsets', 'StatefulSet'),
                           ('daemonsets', 'DaemonSet'), ('cronjobs', 'CronJob'), ('jobs', 'Job')):
        expression = (r'{range .items[*]}{.metadata.namespace}{"|"}{.spec.suspend}{"|"}'
                      + ('{.status.active}' if kind == 'Job' else '') + r'{"\n"}{end}')
        data = read(local_api + ['get', resource, '--all-namespaces', '-o', 'jsonpath=' + expression])
        for row in data.decode('ascii').splitlines():
            ns, suspend, active = row.split('|')
            require(re.fullmatch('[a-z0-9-]+', ns) and suspend in ('', 'true', 'false')
                    and (not active or re.fullmatch('[0-9]+', active)))
            space = ns if ns in ('imbc-dev', 'kube-system') else 'other'
            inventory[(space, kind)] += 1
            if kind == 'CronJob' and suspend != 'true':
                inventory[(space, 'CronJobUnsuspended')] += 1
            if kind == 'Job' and active and int(active) > 0:
                inventory[(space, 'JobRunning')] += 1
    counts = {ns: {kind: n for (space, kind), n in sorted(inventory.items()) if space == ns}
              for ns in ('imbc-dev', 'kube-system', 'other')}
    require(kubeconfig_identity() == config_facts)
    return dict(units=k3s, counts=counts, api='local_k3s_tls')


try:
    boot = boot_path.read_text().strip()
    require(re.fullmatch('[0-9a-f-]{36}', boot))
    revision = live_marker()
    stage = 'timersloaded'
    loaded_timers = members_of_kind(sysctl('list-units', '--all', '--plain', '--type=timer', '--no-legend', '--no-pager'), '.timer')
    stage = 'timerfiles'
    timer_files = members_of_kind(sysctl('list-unit-files', '--type=timer', '--no-legend', '--no-pager'), '.timer')
    stage = 'servicefiles'
    services = members_of_kind(sysctl('list-unit-files', '--type=service', '--no-legend', '--no-pager'), '.service')
    named_runners = [unit for unit in services if deploy_name.search(unit.encode())]
    job_rows = sysctl('list-jobs', '--no-legend', '--no-pager').splitlines()
    active_named_jobs = sum(bool(deploy_name.search(row)) for row in job_rows)
    direct_timer_triggers = 0
    unknown_loaded_timer_target = 0
    for timer in loaded_timers:
        stage = 'timerprops'
        values = props(timer, ('Triggers',))
        targets = values[b'Triggers'].decode('ascii').split()
        if not targets:
            unknown_loaded_timer_target += 1
        for target in targets:
            if not unit_shape.fullmatch(target) or not target.endswith('.service'):
                unknown_loaded_timer_target += 1
                continue
            stage = 'timerexec'
            try:
                executable = sysctl('show', '--value', '--no-pager', '--property=ExecStart', '--', target).strip()
            except subprocess.SubprocessError:
                executable = b''
            if not executable:
                unknown_loaded_timer_target += 1
            if deploy_code.search(executable) or deploy_name.search(target.encode()):
                direct_timer_triggers += 1
    stage = 'cron'
    cron = cron_counts()
    stage = 'kubernetes'
    kube = k3s_counts()
    stage = 'recheck'
    require(boot_path.read_text().strip() == boot and live_marker() == revision)
    print(json.dumps(dict(scope='live-scheduler-observation', checkedUtc=datetime.now(timezone.utc).isoformat(timespec='seconds'),
          revision=revision, writeFence=False, cutoverAuthorized=False, outsideAutomationExcluded=False,
          systemd=dict(loaded_timers=len(loaded_timers),installed_timer_files=len(timer_files),
                       installed_named_candidates=len(named_runners),active_named_jobs=active_named_jobs,
                       direct_timer_triggers=direct_timer_triggers,unknown_loaded_timer_target=unknown_loaded_timer_target),
          cron=cron, deploy_lock=lock_metadata(), kube=kube), sort_keys=True, separators=(',', ':')))
except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
    print(f'IMBC_SCHEDULER_OBSERVATION=refused stage={stage}', file=sys.stderr)
    sys.exit(1)
PY
