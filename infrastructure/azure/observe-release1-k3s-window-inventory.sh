#!/usr/bin/env bash
# Read-only catalog of the IMBC dev K3s objects that a planned stop would affect.
# Never prints pod, image, token, or backing-directory identities.
set +x
set -Eeuo pipefail
[[ "$EUID" == 0 && "$(hostname -s)" == imbc-dev ]]
exec /usr/bin/python3 -I -B - <<'PY'
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile

NS = 'imbc-dev'
SYS = 'kube-system'
BOOT = Path('/proc/sys/kernel/random/boot_id')
CONFIG = Path('/etc/rancher/k3s/k3s.yaml')
SERVER = 'https://127.0.0.1:6443'
NAME = re.compile(r'[a-z0-9][a-z0-9.-]{0,252}')
UID = re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}')
OLD = '335ef02ba5ce1436a3e184c8f20729a08a9f3707'
MARKER = Path('/home/imbc/imbc-platform/.deployed-source-commit')
ENV = {'PATH': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
       'HOME': '/root', 'LC_ALL': 'C', 'NO_PROXY': '127.0.0.1,localhost'}
DEPLOY = {'imbc-api','imbc-worker','imbc-web','imbc-keycloak','imbc-valkey','imbc-mailpit'}
SYSTEM = {'metrics-server','coredns','local-path-provisioner'}
STORAGE = {'imbc-postgres':'/var/lib/postgresql','imbc-rustfs':'/data','imbc-clamav':'/var/lib/clamav'}
JOBS = {(NS,'imbc-migrate'),(NS,'imbc-buckets'),(SYS,'helm-install-gateway-api-crd')}
DOCKER = ('docker','--host','unix:///run/docker.sock')
stage = 'host'

def require(ok):
    if not ok:
        raise ValueError

def read(args):
    output = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True,
        env=ENV, cwd='/', check=True, timeout=18).stdout
    require(len(output) <= 4 * 1024 * 1024)
    return output

def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()

def config_identity():
    info = CONFIG.lstat()
    require(CONFIG.resolve(strict=True) == CONFIG and stat.S_ISREG(info.st_mode)
            and info.st_uid == 0 and not info.st_mode & 0o077)
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns

def kube(cache):
    args = ('k3s','kubectl','--kubeconfig=' + str(CONFIG),'--cache-dir=' + cache,'--request-timeout=10s')
    cfg = json.loads(read((*args,'config','view','--minify','-o','json')))
    cluster, = cfg['clusters']
    user, = cfg['users']
    chosen = cluster['cluster']
    require(chosen.get('server') == SERVER and chosen.get('certificate-authority-data')
            and not any(chosen.get(k) for k in ('insecure-skip-tls-verify','proxy-url','tls-server-name'))
            and not any(user['user'].get(k) for k in ('exec','auth-provider')))
    return (*args,'--server=' + SERVER,'--insecure-skip-tls-verify=false')

def as_items(k, resource, *, namespaced=True):
    rows = json.loads(read((*k,'get',resource,*(['-A'] if namespaced else []),'-o','json')))['items']
    require(type(rows) is list and len(rows) <= 192)
    return rows

def meta(obj):
    m = obj['metadata']
    require(NAME.fullmatch(m['name']) and UID.fullmatch(m['uid']) and not m.get('deletionTimestamp'))
    require(m['resourceVersion'].isdecimal())
    return m

def controller_ref(obj):
    ref, = (r for r in meta(obj).get('ownerReferences',[]) if r.get('controller') is True)
    require(NAME.fullmatch(ref['name']) and UID.fullmatch(ref['uid']))
    return ref['apiVersion'],ref['kind'],ref['name'],ref['uid']

def owner_of(obj, index):
    version, kind, name, uid = controller_ref(obj)
    owner = index[uid]
    require((version,kind,name) == (owner['apiVersion'],owner['kind'],meta(owner)['name'])
            and meta(owner)['namespace'] == meta(obj)['namespace'])
    return owner

def docker_volumes():
    root = Path(read((*DOCKER,'info','--format','{{.DockerRootDir}}')).decode().strip()).resolve(strict=True)
    output = []
    data = set()
    ids = read((*DOCKER,'ps','-q','--no-trunc','--filter','label=com.docker.compose.project=imbc')).decode().splitlines()
    require(2 <= len(ids) == len(set(ids)) <= 51 and all(re.fullmatch(r'[a-f0-9]{64}', ident) for ident in ids))
    shape = ('[{{json .Id}},{{json .State.Running}},{{json .State.StartedAt}},'
             '{{json (index .Config.Labels "com.docker.compose.service")}},{{json .Mounts}}]')
    records = [json.loads(row) for row in read((*DOCKER,'inspect','--type','container','--format',shape,*ids)).splitlines()]
    require(len(records) == len(ids) and {r[0] for r in records} == set(ids))
    for ident,running,started,service,mounts in records:
        require(running is True and NAME.fullmatch(service))
        for mount in mounts:
            if mount['Type'] not in ('bind','volume'):
                continue
            directory = Path(mount['Source']).resolve(strict=True)
            if mount['Type'] == 'volume':
                require(directory.is_relative_to(root/'volumes'))
            if (service,mount['Destination']) in {('postgres','/var/lib/postgresql'),('rustfs','/data')}:
                require(mount['Type'] == 'volume' and (service,mount['Destination']) not in data)
                data.add((service,mount['Destination']))
            facts = directory.stat()
            output.append((ident,str(directory),facts.st_dev,facts.st_ino,mount['Type'],mount['Destination']))
    require(data == {('postgres','/var/lib/postgresql'),('rustfs','/data')})
    return sorted(output), sorted((r[0],r[2]) for r in records)

def volume_inventory(k,pods,index,docker_mounts):
    global stage
    stage = 'pvc_pv_identity'
    claims = as_items(k,'pvc')
    volumes = as_items(k,'pv',namespaced=False)
    require(len(claims) == len(volumes) == len(STORAGE))
    pv_names = {meta(v)['name']:v for v in volumes}
    storage_class, = as_items(k,'storageclass',namespaced=False)
    provisioner = storage_class['provisioner']
    require(meta(storage_class)['name'] == 'local-path' and provisioner == 'rancher.io/local-path')
    roles = {}
    values = []
    for claim in claims:
        m = meta(claim)
        require(m['namespace'] == NS and not m.get('ownerReferences') and claim['status']['phase'] == 'Bound'
                and claim['spec']['storageClassName'] == 'local-path')
        pv = pv_names[claim['spec']['volumeName']]
        pm = meta(pv)
        spec = pv['spec']
        ref = spec['claimRef']
        require((ref['namespace'],ref['name'],ref['uid']) == (NS,m['name'],m['uid'])
                and pv['status']['phase'] == 'Bound' and spec['storageClassName'] == 'local-path'
                and spec['persistentVolumeReclaimPolicy'] == 'Delete'
                and pm['annotations']['pv.kubernetes.io/provisioned-by'] == provisioner)
        users = [(pod, vol['name']) for pod in pods for vol in pod['spec'].get('volumes',[])
                 if vol.get('persistentVolumeClaim',{}).get('claimName') == m['name']]
        (pod, volume_name), = users
        statefulset = owner_of(pod,index)
        role = meta(statefulset)['name']
        require(statefulset['kind'] == 'StatefulSet' and role in STORAGE
                and meta(pod)['name'] == role+'-0' and role not in roles)
        mount, = [x for c in pod['spec']['containers'] for x in c.get('volumeMounts',[])
                  if x['name'] == volume_name]
        require((mount['mountPath'] == STORAGE[role] or mount['mountPath'].startswith(STORAGE[role]+'/'))
                and not (mount.get('subPath') or mount.get('subPathExpr')))
        kind, = [field for field in ('local','hostPath') if field in spec]
        raw = Path(spec[kind]['path'])
        path = raw.resolve(strict=True)
        require(path == raw and path.is_dir() and path.is_relative_to('/var/lib/rancher/k3s/storage')
                and path != Path('/var/lib/rancher/k3s/storage'))
        info = path.stat()
        for _,other,device,inode,_,_ in docker_mounts:
            target = Path(other)
            require(not (target.is_relative_to(path) or path.is_relative_to(target)))
            require((device,inode) != (info.st_dev,info.st_ino))
        selector = spec['nodeAffinity']['required']['nodeSelectorTerms']
        term, = selector
        item, = term['matchExpressions']
        require(item == {'key':'kubernetes.io/hostname','operator':'In','values':['imbc-dev']}
                and not term.get('matchFields'))
        roles[role] = kind
        values.append((m['uid'],pm['uid'],pod['metadata']['uid'],str(path),info.st_dev,info.st_ino))
    require(len({item[-2:] for item in values}) == len(values))
    paths = [Path(value[3]) for value in values]
    require(all(not p.is_relative_to(q) for i,p in enumerate(paths) for j,q in enumerate(paths) if i != j))
    return roles, sorted(values)

def temporary_entries(pod, name):
    require(NAME.fullmatch(name))
    candidates = (Path('/var/lib/kubelet/pods'),Path('/var/lib/rancher/k3s/agent/kubelet/pods'))
    possible = []
    for base in candidates:
        path = base/meta(pod)['uid']/'volumes'/'kubernetes.io~empty-dir'/name
        if path.exists():
            require(path.resolve(strict=True) == path and path.is_dir())
            possible.append(path)
    if not possible:
        return 'unverified'
    found, = possible
    with os.scandir(found) as entries:
        return 'has_entries' if next(entries,None) is not None else 'empty'

def snapshot(k):
    global stage
    stage = 'objects'
    node, = as_items(k,'nodes',namespaced=False)
    n = meta(node)
    require(n['name'] == 'imbc-dev' and not node['spec'].get('unschedulable')
            and node['status']['nodeInfo']['kubeletVersion'] == 'v1.37.2+k3s1'
            and any(x['type']=='Ready' and x['status']=='True' for x in node['status']['conditions']))
    deps = as_items(k,'deployment')
    sets = as_items(k,'statefulset')
    replicasets = as_items(k,'replicaset')
    jobs = as_items(k,'job')
    pods = as_items(k,'pod')
    require({(meta(o)['namespace'],meta(o)['name']) for o in deps}
            == ({(NS,name) for name in DEPLOY} | {(SYS,name) for name in SYSTEM}))
    require({(meta(o)['namespace'],meta(o)['name']) for o in sets} == {(NS,name) for name in STORAGE})
    require({(meta(o)['namespace'],meta(o)['name']) for o in jobs} == JOBS)
    require(not as_items(k,'daemonset,hpa,cronjob,replicationcontroller'))
    require(all(not o['status'].get('active') and any(x['type']=='Complete' and x['status']=='True'
                for x in o['status'].get('conditions',[])) for o in jobs))
    require(all(all(v=='Retain' for v in o['spec'].get('persistentVolumeClaimRetentionPolicy',{}).values())
                for o in sets))
    by_uid = {meta(o)['uid']:o for o in deps+sets+jobs+replicasets}
    require(len(by_uid) == sum(map(len,(deps,sets,jobs,replicasets))))
    require(all(owner_of(rs,by_uid)['kind']=='Deployment' for rs in replicasets))
    stage = 'pod_ownership_images_mounts'
    ephemeral = {}
    workload = Counter()
    fingerprints = []
    running_pods = {}
    for pod in pods:
        m = meta(pod)
        spec = pod['spec']
        owner = owner_of(pod,by_uid)
        kind = owner['kind']
        require(kind in ('ReplicaSet','StatefulSet','Job') and spec['nodeName'] == n['name'])
        if kind == 'ReplicaSet':
            owner = owner_of(owner,by_uid)
        role = owner['metadata']['name']
        require(not spec.get('ephemeralContainers'))
        phase = pod['status']['phase']
        require(phase == ('Succeeded' if kind=='Job' else 'Running'))
        if phase == 'Running':
            require(any(x['type']=='Ready' and x['status']=='True' for x in pod['status']['conditions']))
            workload[(m['namespace'],role)] += 1
            running_pods[m['uid']] = (m['namespace'],role,m.get('labels',{}))
        actual = sorted((s['name'],s['imageID'],s['containerID']) for group in
                    ('containerStatuses','initContainerStatuses') for s in pod['status'].get(group, []))
        require(actual and all(re.search(r'sha256:[a-f0-9]{64}$', v[1]) and
                re.fullmatch(r'containerd://[a-f0-9]{64}',v[2]) for v in actual))
        spec_names = [c['name'] for key in ('containers','initContainers') for c in spec.get(key,[])]
        require(sorted(v[0] for v in actual)==sorted(spec_names))
        empty = {v['name'] for v in spec.get('volumes',[]) if 'emptyDir' in v}
        mounts = sorted({mount['mountPath'] for c in spec['containers']+spec.get('initContainers',[])
                         for mount in c.get('volumeMounts',[]) if mount['name'] in empty})
        if empty:
            require(mounts)
            if m['namespace']==NS:
                require(role in {'imbc-api','imbc-worker','imbc-web'} and mounts==['/tmp'])
            entry = ephemeral.setdefault(role,Counter())
            entry['volumes'] += len(empty)
            entry['pods'] += 1
            if m['namespace']==NS:
                entry['tmpMounts'] += 1
                entry.update(temporary_entries(pod, name) for name in empty)
        fingerprints.append((m['uid'], controller_ref(pod), actual, mounts))
    scale = {}
    for item in deps+sets:
        m = meta(item)
        require(item['spec']['replicas'] == workload[(m['namespace'],m['name'])] and item['spec']['replicas'] > 0)
        scale[m['name']] = item['spec']['replicas']
    require({r for r in ephemeral if r in DEPLOY} == {'imbc-api','imbc-web','imbc-worker'})
    stage = 'budgets_and_automation'
    pdbs = as_items(k,'pdb')
    require({(meta(p)['namespace'],meta(p)['name']) for p in pdbs}
            == {(NS,x) for x in ('imbc-api','imbc-worker','imbc-web')})
    budgets = {}
    for row in pdbs:
        m = meta(row)
        s = row['status']
        spec = row['spec']
        require(spec['selector'] == {'matchLabels':{'app.kubernetes.io/name':m['name']}})
        selected = {uid for uid,(ns,_,labels) in running_pods.items()
                    if ns == NS and labels.get('app.kubernetes.io/name') == m['name']}
        owned = {uid for uid,(ns,role,_) in running_pods.items() if ns == NS and role == m['name']}
        require(bool(selected) and selected == owned)
        bound, = [key for key in ('minAvailable','maxUnavailable') if key in spec]
        require(type(spec[bound]) is int and spec[bound] >= 0)
        require(s['observedGeneration'] == m['generation'])
        budgets[m['name']] = {key:s[key] for key in ('currentHealthy','desiredHealthy','disruptionsAllowed')}
        require(all(type(value) is int and value >= 0 for value in budgets[m['name']].values()))
        budgets[m['name']][bound] = spec[bound]
        budgets[m['name']]['readyPodsSelected'] = len(selected)
    auto = as_items(k,'mutatingwebhookconfiguration,validatingwebhookconfiguration',namespaced=False)
    policies = as_items(k,'validatingadmissionpolicies,mutatingadmissionpolicies',namespaced=False)
    controllers = sorted((meta(o)['uid'],meta(o).get('generation'),digest(o['spec']),
                          digest(meta(o).get('ownerReferences',[]))) for o in deps+sets+jobs+replicasets+pdbs)
    write_hooks = sorted((meta(o)['uid'], meta(o)['resourceVersion']) for o in auto+policies)
    mounts, running = docker_volumes()
    roles, bindings = volume_inventory(k,pods,by_uid,mounts)
    return {'nodeUid':n['uid'],'replicas':scale,'emptyDirUses':ephemeral,'pdb':budgets,'volumeKinds':roles,
            'webhookConfigurations':len(auto),'admissionPolicies':len(policies),
            'trackedReadyPods':sum(workload.values()), 'completedJobs':len(jobs),
            'containerImageIdReferences':sum(len(p[-2]) for p in fingerprints),
            'composeRunningContainerCount':len(running),'composeBindAndVolumeMounts':len(mounts),
            'digest':digest((n['uid'],controllers,sorted(fingerprints),bindings,mounts,running,write_hooks))}

try:
    boot = BOOT.read_text().strip()
    require(UID.fullmatch(boot) and MARKER.read_text().strip() == OLD)
    config = config_identity()
    unit = ('systemctl','show','-p','MainPID,InvocationID,ActiveState','k3s.service')
    service = read(unit)
    require(b'ActiveState=active' in service)
    with tempfile.TemporaryDirectory(prefix='imbc-k3s-inventory-') as cache:
        k = kube(cache)
        observed = snapshot(k)
        repeated = snapshot(k)
    stage = 'recheck'
    require(observed == repeated and BOOT.read_text().strip() == boot and config_identity()==config
            and MARKER.read_text().strip()==OLD and read(unit)==service)
    observed.pop('nodeUid')
    observed.update(scope='k3s_window_inventory_read_only', servingCompose=OLD,
                    scaleAuthorized=False, storageContentsAssessed=False)
    print(json.dumps(observed,sort_keys=True,separators=(',', ':')))
except (OSError, ValueError, KeyError, TypeError, AttributeError, RuntimeError, subprocess.SubprocessError):
    print('IMBC_K3S_WINDOW_INVENTORY=refused stage=' + stage)
    raise SystemExit(1)
PY
