#!/usr/bin/env bash
# Before the maintenance window: metadata only; cannot scale, stop, or mask anything.
set +x
set -Eeuo pipefail
[[ "$EUID" == 0 && "$(hostname -s)" == imbc-dev ]]

exec /usr/bin/python3 -I -B - <<'PY'
from collections import Counter
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile

ENV = {'PATH': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
       'HOME': '/root', 'LC_ALL': 'C', 'NO_PROXY': '127.0.0.1,localhost'}
CONFIG = Path('/etc/rancher/k3s/k3s.yaml')
RUNTIME = Path('/run/k3s/containerd/containerd.sock')
DOCKER = Path('/run/docker.sock')
BOOT = Path('/proc/sys/kernel/random/boot_id')
SERVER = 'https://127.0.0.1:6443'
NAME = re.compile(r'[a-z0-9][a-z0-9.-]{0,252}')
ID = re.compile(r'[a-f0-9]{64}')
UUID = re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}')
NS = ('imbc-dev', 'kube-system')
UNIT = 'k3s.service'
stage = 'host'

def require(condition):
    if not condition:
        raise ValueError

def read(args):
    value = subprocess.run(args, cwd='/', env=ENV, stdin=subprocess.DEVNULL,
                           capture_output=True, check=True, timeout=12).stdout
    require(len(value) <= 1024 * 1024)
    return value

def properties(unit, keys):
    raw = read(['systemctl', 'show', '--all', '--no-pager', '-p', ','.join(keys), '--', unit])
    pairs = [line.split('=', 1) for line in raw.decode().splitlines()]
    result = dict(pairs)
    require(len(pairs) == len(keys) and set(result) == set(keys))
    return result

def identity(path, mode):
    info = path.lstat()
    require(path.resolve(strict=True) == path and mode(info.st_mode) and info.st_uid == 0)
    return info.st_dev, info.st_ino, info.st_mode

def unit():
    keys = ('LoadState', 'ActiveState', 'SubState', 'UnitFileState', 'KillMode',
            'Restart', 'MainPID', 'ControlGroup', 'FragmentPath', 'DropInPaths')
    result = properties(UNIT, keys)
    require(result['LoadState'] == 'loaded' and result['ActiveState'] == 'active'
            and result['SubState'] == 'running' and result['MainPID'].isdecimal()
            and int(result['MainPID']) > 1
            and result['ControlGroup'].endswith('/' + UNIT)
            and result['UnitFileState'] in ('enabled', 'disabled', 'static')
            and result['KillMode'] in ('control-group', 'mixed', 'process', 'none')
            and result['Restart'] in ('no','always','on-success','on-failure','on-abnormal',
                                      'on-abort','on-watchdog'))
    fragment = Path(result['FragmentPath'])
    require(fragment.is_absolute() and fragment.name == UNIT)
    identity(fragment, stat.S_ISREG)
    # Only existence is needed: never read or change an existing mask/unit entry.
    result['persistentMaskPathCollision'] = os.path.lexists('/etc/systemd/system/' + UNIT)
    result['fragmentInEtc'] = fragment.parent == Path('/etc/systemd/system')
    return result

def kube(cache):
    config = identity(CONFIG, stat.S_ISREG)
    require(not config[2] & 0o022)
    base = ['k3s', 'kubectl', '--kubeconfig=' + str(CONFIG), '--cache-dir=' + cache,
            '--request-timeout=8s']
    selected = json.loads(read(base + ['config', 'view', '--minify', '-o', 'json']))
    cluster, = selected['clusters']
    user, = selected['users']
    chosen = cluster['cluster']
    require(chosen.get('server') == SERVER and chosen.get('certificate-authority-data')
            and not any(chosen.get(k) for k in ('insecure-skip-tls-verify','proxy-url','tls-server-name'))
            and not any(user['user'].get(k) for k in ('exec','auth-provider')))
    return base + ['--server=' + SERVER, '--insecure-skip-tls-verify=false']

def rows(k, resources, columns, namespaced=True):
    expression = '{range .items[*]}' + '{"|"}'.join(columns) + r'{"\n"}{end}'
    flags = ['--all-namespaces'] if namespaced else []
    parsed = [line.split('|') for line in read(k + ['get', resources, *flags,
              '-o', 'jsonpath=' + expression]).decode().splitlines()]
    require(len(parsed) <= 512 and all(len(line) == len(columns) for line in parsed))
    return parsed

def counts(k):
    nodes = rows(k, 'nodes', ['{.status.conditions[?(@.type=="Ready")].status}',
                            '{.status.nodeInfo.kubeletVersion}'], False)
    (ready, version), = nodes
    require(ready == 'True' and re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+\+k3s[0-9]+', version))
    controller_rows = rows(k, 'deployments,statefulsets,daemonsets,replicasets,cronjobs,hpa',
        ['{.metadata.namespace}', '{.kind}', '{.spec.replicas}',
         '{.spec.persistentVolumeClaimRetentionPolicy.whenScaled}',
         '{.spec.persistentVolumeClaimRetentionPolicy.whenDeleted}',
         '{.metadata.ownerReferences[?(@.controller==true)].kind}'])
    controllers = {}
    for ns, kind, replicas, when_scaled, when_deleted, parent in controller_rows:
        require(NAME.fullmatch(ns) and kind in ('Deployment','StatefulSet','DaemonSet',
                'ReplicaSet','CronJob','HorizontalPodAutoscaler') and (not replicas or replicas.isdecimal())
                and when_scaled in ('','Retain','Delete') and when_deleted in ('','Retain','Delete')
                and len(parent) <= 64)
        count = controllers.setdefault(ns if ns in NS else 'other', Counter())
        count[kind] += 1
        if kind in ('Deployment','StatefulSet'):
            require(replicas.isdecimal())
            count[kind + 'DesiredReplicas'] += int(replicas)
        if kind == 'StatefulSet':
            count['statefulNonRetainPolicies'] += 'Delete' in (when_scaled, when_deleted)
        if kind == 'ReplicaSet':
            count['standaloneReplicaSets'] += parent != 'Deployment'
    for ns, active, complete in rows(k, 'jobs', ['{.metadata.namespace}', '{.status.active}',
            '{.status.conditions[?(@.type=="Complete")].status}']):
        require(NAME.fullmatch(ns) and (not active or active.isdecimal())
                and complete in ('','True','False','Unknown'))
        count = controllers.setdefault(ns if ns in NS else 'other', Counter())
        count['Job'] += 1
        count['nonCompleteJobs'] += complete != 'True' or bool(active and int(active) > 0)
    pods = {}
    for ns, phase, parent, mirror, deletion, empty_dir in rows(k, 'pods', ['{.metadata.namespace}',
            '{.status.phase}', '{.metadata.ownerReferences[?(@.controller==true)].kind}',
            r'{.metadata.annotations.kubernetes\.io/config\.mirror}', '{.metadata.deletionTimestamp}',
            '{range .spec.volumes[?(@.emptyDir)]}{"x"}{end}']):
        require(NAME.fullmatch(ns) and phase in ('Pending','Running','Succeeded','Failed','Unknown')
                and len(parent) <= 64 and len(mirror) <= 128 and len(deletion) <= 64
                and re.fullmatch('x*', empty_dir))
        count = pods.setdefault(ns if ns in NS else 'other', Counter())
        count[phase] += 1
        count['nonScaleControllerPods'] += parent not in ('ReplicaSet','StatefulSet','Job')
        count['mirrorPods'] += bool(mirror)
        count['terminatingPods'] += bool(deletion)
        count['podsWithEmptyDir'] += bool(empty_dir)
    volumes = {}
    indexed_pvs = {}
    for name, ns, claim, uid, phase, policy in rows(k, 'pv', ['{.metadata.name}',
            '{.spec.claimRef.namespace}', '{.spec.claimRef.name}', '{.spec.claimRef.uid}',
            '{.status.phase}', '{.spec.persistentVolumeReclaimPolicy}'], False):
        require(NAME.fullmatch(name) and name not in indexed_pvs and policy in ('Retain','Delete','Recycle'))
        indexed_pvs[name] = (ns, claim, uid, phase, policy)
    for ns, name, uid, phase, bound, owners in rows(k, 'pvc', ['{.metadata.namespace}',
            '{.metadata.name}', '{.metadata.uid}', '{.status.phase}', '{.spec.volumeName}',
            '{range .metadata.ownerReferences[*]}{"x"}{end}']):
        require(NAME.fullmatch(ns) and NAME.fullmatch(name) and UUID.fullmatch(uid)
                and phase in ('Bound','Pending','Lost')
                and (not bound or NAME.fullmatch(bound)) and re.fullmatch('x*', owners))
        count = volumes.setdefault(ns if ns in NS else 'other', Counter())
        count[phase] += 1
        count['ownedClaims'] += bool(owners)
        count['boundToVolume'] += bool(bound)
        target = indexed_pvs.get(bound)
        if not target or target[:4] != (ns, name, uid, 'Bound') or phase != 'Bound':
            count['claimRefMismatches'] += 1
        else:
            count['matchedPvReclaim' + target[4]] += 1
    attachments = rows(k, 'volumeattachments.storage.k8s.io', ['{.status.attached}'], False)
    pdb = rows(k, 'poddisruptionbudgets.policy', ['{.metadata.namespace}'])
    return {'controllers': controllers, 'pods': pods, 'claims': volumes, 'kubeletVersion': version,
            'volumeAttachmentCount': len(attachments), 'podDisruptionBudgetCount': len(pdb)}

def cri():
    global stage
    base = ['k3s', 'crictl', '--config=/dev/null', '--runtime-endpoint=unix://' + str(RUNTIME),
            '--image-endpoint=unix://' + str(RUNTIME), '--timeout=5s']
    stage = 'cri_sandbox_query'
    sandbox_data = json.loads(read(base + ['pods', '-o', 'json']))
    stage = 'cri_container_query'
    container_data = json.loads(read(base + ['ps', '-a', '-o', 'json']))
    stage = 'cri_schema'
    require(type(sandbox_data['items']) is list and type(container_data['containers']) is list)
    sandbox_ids, container_ids, result = set(), set(), {}
    for pod in sandbox_data['items']:
        key, namespace, state = pod['id'], pod['metadata']['namespace'], pod['state']
        require(ID.fullmatch(key) and key not in sandbox_ids and NAME.fullmatch(namespace)
                and state in ('SANDBOX_READY','SANDBOX_NOTREADY'))
        sandbox_ids.add(key)
        result.setdefault(namespace if namespace in NS else 'other', Counter())[state] += 1
    orphans = 0
    for container in container_data['containers']:
        ident = container['id']
        require(ID.fullmatch(ident) and ident not in container_ids and ID.fullmatch(container['podSandboxId']))
        container_ids.add(ident)
        state = container['state']
        require(state in ('CONTAINER_RUNNING','CONTAINER_CREATED','CONTAINER_EXITED','CONTAINER_UNKNOWN'))
        result.setdefault('containers', Counter())[state] += 1
        orphans += container['podSandboxId'] not in sandbox_ids
    return result, orphans

try:
    boot = BOOT.read_text().strip()
    require(UUID.fullmatch(boot))
    serving = Path('/home/imbc/imbc-platform/.deployed-source-commit')
    old = serving.read_text().strip()
    require(old == '335ef02ba5ce1436a3e184c8f20729a08a9f3707')
    stage = 'service'
    before = unit()
    other = {}
    for name in ('k3s-agent', 'rke2-server', 'rke2-agent'):
        peer = properties(name + '.service', ('LoadState','ActiveState'))
        require(peer['LoadState'] == 'not-found' and peer['ActiveState'] == 'inactive')
        other[name] = peer
    stage = 'runtime_socket'
    runtime = identity(RUNTIME, stat.S_ISSOCK)
    docker = identity(DOCKER, stat.S_ISSOCK)
    require(runtime[:2] != docker[:2])
    stage = 'kubernetes'
    config = identity(CONFIG, stat.S_ISREG)
    with tempfile.TemporaryDirectory(prefix='imbc-k3-drain-read-') as cache:
        observed = counts(kube(cache))
    stage = 'cri'
    runtime_counts, orphans = cri()
    stage = 'recheck'
    require(unit() == before and BOOT.read_text().strip() == boot and serving.read_text().strip() == old
            and identity(CONFIG, stat.S_ISREG) == config and identity(RUNTIME, stat.S_ISSOCK) == runtime
            and identity(DOCKER, stat.S_ISSOCK) == docker)
    print(json.dumps({'scope': 'k3s_drain_preflight_observation_only', 'servingCompose': old,
        'service': {key: before[key] for key in ('UnitFileState','KillMode','Restart','fragmentInEtc',
                    'persistentMaskPathCollision')} | {'dropInCount': len(before['DropInPaths'].split())},
        'otherKubernetesServicesAbsent': len(other), 'separateRuntimeSocket': True,
        'kubernetes': observed, 'criCounts': runtime_counts, 'orphanContainerRecords': orphans,
        'fenceEstablished': False, 'runtimeStopped': False}, sort_keys=True, separators=(',', ':')))
except (OSError, TypeError, ValueError, KeyError, AttributeError, subprocess.SubprocessError):
    print('IMBC_K3S_DRAIN_OBSERVATION=refused stage=' + stage)
    raise SystemExit(1)
PY
