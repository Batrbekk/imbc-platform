#!/usr/bin/env bash
# Account for this dev host's Kubernetes workloads and declared routes. Read only.
set +x
set -Eeuo pipefail
[[ "$EUID" == 0 && "$(hostname -s)" == imbc-dev ]]

exec /usr/bin/python3 -I -B - <<'PY'
from collections import Counter
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile

ENV = {'PATH': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
       'HOME': '/root', 'LC_ALL': 'C', 'NO_PROXY': '127.0.0.1,localhost'}
APP = Path('/home/imbc/imbc-platform')
OLD = '335ef02ba5ce1436a3e184c8f20729a08a9f3707'
BOOT = Path('/proc/sys/kernel/random/boot_id')
CONFIG = Path('/etc/rancher/k3s/k3s.yaml')
SERVER = 'https://127.0.0.1:6443'
DOCKER = ['docker', '--host', 'unix:///run/docker.sock']
CORE = {'Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob'}
NAME = re.compile('[a-z0-9][a-z0-9.-]{0,252}')
stage = 'host'


def require(ok):
    if not ok:
        raise ValueError


def read(args, limit=768 * 1024, data=None):
    call = subprocess.run(args, input=data, capture_output=True, env=ENV, cwd='/', check=True, timeout=12)
    require(len(call.stdout) <= limit)
    return call.stdout


def marker():
    values = []
    for name in ('.deployed-revision', '.deployed-source-commit'):
        try:
            fd = os.open(APP / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except FileNotFoundError:
            continue
        with os.fdopen(fd, 'rb') as source:
            require(stat.S_ISREG(os.fstat(source.fileno()).st_mode))
            values.append(source.read(43))
    require(values and all(v in (OLD.encode(), (OLD + '\n').encode()) for v in values))
    return OLD


def config_identity():
    meta = CONFIG.lstat()
    require(CONFIG.resolve(strict=True) == CONFIG and stat.S_ISREG(meta.st_mode)
            and meta.st_uid == 0 and not meta.st_mode & 0o022)
    return (meta.st_dev, meta.st_ino, meta.st_mode, meta.st_size, meta.st_mtime_ns, meta.st_ctime_ns)


def local_kube(cache):
    base = ['k3s', 'kubectl', '--kubeconfig=' + str(CONFIG), '--cache-dir=' + cache, '--request-timeout=8s']
    selected = json.loads(read(base + ['config', 'view', '--minify', '-o', 'json']))
    cluster, = selected['clusters']
    user, = selected['users']
    chosen = cluster['cluster']
    require(chosen.get('server') == SERVER and chosen.get('certificate-authority-data')
            and not any(chosen.get(k) for k in ('insecure-skip-tls-verify', 'proxy-url', 'tls-server-name'))
            and not any(user['user'].get(k) for k in ('exec', 'auth-provider')))
    return base + ['--server=' + SERVER, '--insecure-skip-tls-verify=false']


def scope(namespace):
    require(NAME.fullmatch(namespace))
    return namespace if namespace in ('imbc-dev', 'kube-system') else 'other'


def records(kube, resources, columns, *, namespaced=True, managed=False):
    expression = '{range .items[*]}' + '{"|"}'.join(columns) + r'{"\n"}{end}'
    option = ['--all-namespaces'] if namespaced else []
    if managed:
        option.append('--show-managed-fields=true')
    result = [row.split('|') for row in read(kube + ['get', resources, *option, '-o', 'jsonpath=' + expression]).decode().splitlines()]
    require(len(result) <= 1024 and all(len(row) == len(columns) for row in result))
    return result


def controllers(kube):
    rows = records(kube, 'deployments,statefulsets,daemonsets,cronjobs,jobs',
                   ['{.metadata.namespace}', '{.kind}', r'{.metadata.labels.app\.kubernetes\.io/managed-by}',
                    '{range .metadata.managedFields[*]}{.manager}{":"}{.subresource}{","}{end}'], managed=True)
    counts, admins, automation = {}, Counter(), Counter()
    for namespace, kind, managed_by, raw_managers in rows:
        lane = scope(namespace)
        require(kind in CORE)
        counts.setdefault(lane, Counter())[kind] += 1
        if lane != 'imbc-dev':
            continue
        admins['helmLabel' if managed_by.lower() == 'helm' else 'otherLabel' if managed_by else 'noLabel'] += 1
        names = set()
        for value in raw_managers.rstrip(',').split(',') if raw_managers else ():
            actor, separator, sub = value.partition(':')
            require(separator and actor and len(actor) <= 128)
            if not sub:
                names.add(actor.lower())
        automation['kubectl'] += any(a.startswith('kubectl') for a in names)
        automation['helm'] += 'helm' in names
        automation['gitops'] += any(any(x in a for x in ('argocd', 'argoproj', 'helm-controller',
            'kustomize-controller', 'flux', 'fleet-controller')) for a in names)
    return counts, admins, automation


def socket_indicators(kube):
    exposure, pod_states, pvcs = {}, {}, Counter()
    service_rows = records(kube, 'services', ['{.metadata.namespace}', '{.spec.type}',
        '{range .spec.ports[*]}{.nodePort}{","}{end}', '{range .spec.externalIPs[*]}{"x"}{end}'])
    for namespace, kind, ports, ips in service_rows:
        found = exposure.setdefault(scope(namespace), Counter())
        require(kind in ('ClusterIP', 'NodePort', 'LoadBalancer', 'ExternalName'))
        found[kind] += 1
        for port in ports.split(','):
            if port:
                require(port.isdecimal() and 1 <= int(port) <= 65535)
                found['nodePorts'] += 1
        require(not ips or re.fullmatch('x+', ips))
        found['externalIPServices'] += bool(ips)
    pods = records(kube, 'pods', ['{.metadata.namespace}', '{.status.phase}', '{.spec.hostNetwork}',
        '{.status.conditions[?(@.type=="Ready")].status}',
        '{range .spec.containers[*]}{range .ports[*]}{.hostPort}{","}{end}{end}{range .spec.initContainers[*]}{range .ports[*]}{.hostPort}{","}{end}{end}'])
    for namespace, phase, host, ready, ports in pods:
        found = pod_states.setdefault(scope(namespace), Counter())
        require(phase in ('Pending', 'Running', 'Succeeded', 'Failed', 'Unknown')
                and host in ('', 'true', 'false') and ready in ('', 'True', 'False', 'Unknown'))
        found[phase] += 1
        found['ready'] += ready == 'True'
        found['hostNetwork'] += host == 'true'
        found['hostPortPods'] += bool(ports.rstrip(','))
    for (ns,) in records(kube, 'pvc', ['{.metadata.namespace}']):
        pvcs[scope(ns)] += 1
    return exposure, pod_states, pvcs


def route_indicators(kube):
    routes = {}
    names = {name for (name,) in records(kube, 'crd', ['{.metadata.name}'], namespaced=False)}
    require(all(NAME.fullmatch(name) for name in names))
    # Check known routes and report whether the cluster advertises alternatives.
    registered = ('gateways.gateway.networking.k8s.io', 'httproutes.gateway.networking.k8s.io',
                  'tlsroutes.gateway.networking.k8s.io', 'tcproutes.gateway.networking.k8s.io',
                  'udproutes.gateway.networking.k8s.io', 'grpcroutes.gateway.networking.k8s.io',
                  'ingressroutes.traefik.io', 'ingressroutes.traefik.containo.us')
    for kind in ('ingresses.networking.k8s.io', *(r for r in registered if r in names)):
        routes[kind] = Counter(scope(ns) for (ns,) in records(kube, kind, ['{.metadata.namespace}']))
    gitops = ('argoproj.io', 'toolkit.fluxcd.io', 'fleet.cattle.io')
    return (routes, sum(name.endswith(gitops) for name in names),
            sum(name.endswith(('.gateway.networking.k8s.io', '.traefik.io', '.traefik.containo.us'))
                and name not in registered for name in names))


def caddy_observation():
    ids = read(DOCKER + ['ps', '--no-trunc', '-q', '--filter', 'label=com.docker.compose.project=imbc',
                          '--filter', 'label=com.docker.compose.service=caddy']).decode().splitlines()
    ident, = ids
    require(re.fullmatch('[0-9a-f]{64}', ident))
    fact = json.loads(read(DOCKER + ['inspect', '--type', 'container', '--format',
        '[{{json .State.Running}},{{json .HostConfig.PortBindings}},{{json .State.StartedAt}}]', ident]))
    require(fact[0] is True and all(any(row.get('HostPort') == port
        for row in fact[1].get(port + '/tcp', [])) for port in ('80','443')))
    known = {'api:3001', 'web:3000', 'keycloak:8080', 'mailpit:8025'}
    try:
        # A raw loopback socket does not use proxy variables or follow redirects.
        raw = read(DOCKER + ['exec', '-i', ident, 'nc', '-w', '4', '127.0.0.1', '2019'],
                   data=(b'GET /config/apps/http/servers/ HTTP/1.0\r\n'
                         b'Host: localhost:2019\r\nConnection: close\r\n\r\n'))
        head, sep, body = raw.partition(b'\r\n\r\n')
        require(sep and re.fullmatch(rb'HTTP/1\.[01] 200 [^\r\n]+', head.split(b'\r\n', 1)[0]))
        config = json.loads(body)
    except (subprocess.SubprocessError, OSError, ValueError):
        return ident, fact[2], {'composePublished80And443': True, 'activeProxyConfigRead': False}
    handlers = []
    def walk(item):
        if type(item) is list:
            for value in item:
                walk(value)
        elif type(item) is dict:
            if item.get('handler') == 'reverse_proxy':
                handlers.append(item)
            for value in item.values():
                walk(value)
    walk(config)
    dials = [u.get('dial') for p in handlers for u in p.get('upstreams', [])]
    require(all(type(dial) is str and len(dial) <= 400 for dial in dials))
    return ident, fact[2], {'composePublished80And443': True, 'activeProxyConfigRead': True,
           'knownComposeTargets': len(set(dials) & known), 'otherStaticTargets': len(set(dials) - known),
           'dynamicOrEmptyProxyHandlers': sum(bool(p.get('dynamic_upstreams')) or not p.get('upstreams') for p in handlers)}


try:
    boot = BOOT.read_text().strip()
    require(re.fullmatch('[a-f0-9-]{36}', boot) and marker() == OLD)
    require(read(['systemctl', 'is-active', 'k3s.service']).strip() == b'active')
    instance = config_identity()
    with tempfile.TemporaryDirectory(prefix='imbc-k3-read-') as cache:
        kube = local_kube(cache)
        stage = 'nodes'
        nodes = records(kube, 'nodes', ['{.metadata.name}', '{.status.conditions[?(@.type=="Ready")].status}'],
                        namespaced=False)
        require(nodes and all(NAME.fullmatch(n) and r in ('','True','False','Unknown') for n,r in nodes))
        stage = 'controllers'
        inventory, labels, managers = controllers(kube)
        stage = 'declared_exposure'
        services, pods, volumes = socket_indicators(kube)
        routes, gitops, extra_routes = route_indicators(kube)
    stage = 'active_compose_proxy'
    caddy_id, started, proxy = caddy_observation()
    current = json.loads(read(DOCKER + ['inspect', '--type', 'container', '--format',
        '[{{json .State.Running}},{{json .State.StartedAt}}]', caddy_id]))
    stage = 'recheck'
    require(current == [True, started] and BOOT.read_text().strip() == boot
            and marker() == OLD and config_identity() == instance
            and read(['systemctl', 'is-active', 'k3s.service']).strip() == b'active')
    print(json.dumps({'scope': 'asset_and_route_observation_only', 'k3sApi': 'local_tls',
        'checkedUtc': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'servingCompose': OLD,
        'nodeCount': len(nodes), 'readyNodeCount': sum(r=='True' for _,r in nodes), 'controllers': inventory,
        'devManagementLabels': labels, 'devSpecManagers': managers, 'gitopsApiKindCount': gitops,
        'services': services, 'pods': pods, 'pvcCounts': volumes, 'observedRoutes': routes,
        'otherRouteApiKindCount': extra_routes, 'caddy': proxy,
        'writeFence': False, 'ownerAuthorized': False, 'noTrafficEstablished': False}, sort_keys=True, separators=(',', ':')))
except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError, subprocess.SubprocessError):
    print('IMBC_K3S_SCOPE=refused stage=' + stage)
    raise SystemExit(1)
PY
