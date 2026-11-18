#!/usr/bin/env bash
# Metadata only. Inspect the exact Stage 3b nginx temporary volume and admission rule scope.
set +x
set -Eeuo pipefail
[[ "$EUID" == 0 && "$(hostname -s)" == imbc-dev ]]
exec /usr/bin/python3 -I -B - <<'PY'
from collections import Counter
from contextlib import ExitStack
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile

ENV={'PATH':'/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin','LC_ALL':'C',
     'HOME':'/root','NO_PROXY':'127.0.0.1,localhost'}
CONFIG=Path('/etc/rancher/k3s/k3s.yaml')
BASE=Path('/home/imbc/imbc-platform/.deployed-source-commit')
OLD='335ef02ba5ce1436a3e184c8f20729a08a9f3707'
SERVER='https://127.0.0.1:6443'
BOOT=Path('/proc/sys/kernel/random/boot_id')
SOCKET='unix:///run/k3s/containerd/containerd.sock'
DIRECTORY=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW
stage='host'

def need(value):
    if not value: raise ValueError

def read(args):
    p=subprocess.run(args,stdin=subprocess.DEVNULL,capture_output=True,env=ENV,cwd='/',check=True,timeout=12)
    need(len(p.stdout)<=2**20)
    return p.stdout

def local_kube(cache):
    meta=CONFIG.lstat()
    need(CONFIG.resolve(strict=True)==CONFIG and meta.st_uid==0 and stat.S_ISREG(meta.st_mode) and not meta.st_mode&0o077)
    args=('k3s','kubectl','--kubeconfig='+str(CONFIG),'--cache-dir='+cache,'--request-timeout=8s')
    view=json.loads(read((*args,'config','view','--minify','-o','json')))
    c,=view['clusters']
    u,=view['users']
    v=c['cluster']
    need(v.get('server')==SERVER and v.get('certificate-authority-data')
         and not any(v.get(key) for key in ('insecure-skip-tls-verify','proxy-url','tls-server-name'))
         and not any(u['user'].get(key) for key in ('exec','auth-provider')))
    identity=(meta.st_dev,meta.st_ino,meta.st_size,meta.st_mtime_ns,meta.st_ctime_ns)
    return (*args,'--server='+SERVER,'--insecure-skip-tls-verify=false'),identity

def get(k,*selection):
    return json.loads(read((*k,'get',*selection,'-o','json')))

def owner(k,obj,kind,resource):
    ref,=[r for r in obj['metadata'].get('ownerReferences',[]) if r.get('controller') is True]
    need(ref['kind']==kind and ref['apiVersion']=='apps/v1' and re.fullmatch('[a-z0-9][a-z0-9.-]{0,252}',ref['name']))
    result=get(k,'-n','imbc-dev',resource,ref['name'])
    m=result['metadata']
    need(result['kind']==kind and result['apiVersion']==ref['apiVersion'] and m['name']==ref['name']
         and m['uid']==ref['uid'] and m['namespace']=='imbc-dev' and not m.get('deletionTimestamp'))
    return result

def nginx_tmp(k):
    global stage
    stage='pod_and_runtime'
    pods=get(k,'-n','imbc-dev','pods','-l','app.kubernetes.io/name=imbc-web')['items']
    pod,=pods
    namespace=pod['metadata']['namespace']
    uid=pod['metadata']['uid']
    need(namespace=='imbc-dev' and re.fullmatch('[0-9a-f-]{36}',uid)
         and not pod['metadata'].get('deletionTimestamp') and pod['status']['phase']=='Running')
    deployment=owner(k,owner(k,pod,'ReplicaSet','replicaset'),'Deployment','deployment')
    need(deployment['metadata']['name']=='imbc-web')
    spec,=pod['spec']['containers']
    state,=pod['status']['containerStatuses']
    need(spec['name']==state['name'] and state['ready'] is True and 'running' in state['state'])
    need(spec['securityContext']['readOnlyRootFilesystem'] is True)
    mount,=[m for m in spec.get('volumeMounts',[]) if m['mountPath']=='/tmp']
    need(not mount.get('subPath') and not mount.get('subPathExpr'))
    volume,=[v for v in pod['spec']['volumes'] if v['name']==mount['name']]
    need('emptyDir' in volume and re.fullmatch('[a-z0-9.-]{1,63}',volume['name']))
    cid=state['containerID'].removeprefix('containerd://')
    need(re.fullmatch('[a-f0-9]{64}',cid))
    cri=json.loads(read(('k3s','crictl','--config=/dev/null','--runtime-endpoint='+SOCKET,
                         '--image-endpoint='+SOCKET,'--timeout=5s','inspect','-o','json',cid)))
    c=cri['status']
    need(c['id']==cid and c['state']=='CONTAINER_RUNNING')
    pid=cri['info']['pid']
    need(type(pid) is int and pid>1)
    src,=[m['hostPath'] for m in c['mounts'] if m['containerPath']=='/tmp']
    host=Path(src)
    allowed_roots=(Path('/var/lib/kubelet/pods'),Path('/var/lib/rancher/k3s/agent/kubelet/pods'))
    need(host in {base/uid/'volumes'/'kubernetes.io~empty-dir'/volume['name'] for base in allowed_roots})
    need(host.resolve(strict=True)==host and host.is_dir())
    proc=Path('/proc')/str(pid)
    need((proc/'comm').read_bytes().strip()==b'nginx')
    parts=(proc/'stat').read_bytes().rsplit(b')',1)[1].split()
    proc_path=proc/'root'
    mounted=(proc_path/'tmp').stat()
    live=host.stat()
    need((mounted.st_dev,mounted.st_ino)==(live.st_dev,live.st_ino))
    stage='nginx_readonly_configuration'
    with ExitStack() as handles:
        # The proc magic link is intentional; the path below the opened root may not use symlinks.
        parent=os.open(proc_path,os.O_RDONLY|os.O_DIRECTORY)
        handles.callback(os.close,parent)
        for component in ('etc','nginx'):
            parent=os.open(component,DIRECTORY,dir_fd=parent)
            handles.callback(os.close,parent)
        fd=os.open('nginx.conf',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=parent)
        with os.fdopen(fd,'rb') as f:
            meta=os.fstat(f.fileno())
            need(stat.S_ISREG(meta.st_mode) and 0<meta.st_size<=65536
                 and os.fstatvfs(f.fileno()).f_flag&os.ST_RDONLY)
            config=f.read(65537)
            need(len(config)==meta.st_size)
    parent_names={'client_body_temp_path':'client_temp','proxy_temp_path':'proxy_temp','fastcgi_temp_path':'fastcgi_temp',
                  'uwsgi_temp_path':'uwsgi_temp','scgi_temp_path':'scgi_temp'}
    no_comments=re.sub(rb'(?m)#.*$',b'',config)
    for directive,name in {**parent_names,'pid':'nginx.pid'}.items():
        pattern=rb'(?m)^\s*'+directive.encode()+rb'\s+/tmp/'+re.escape(name.encode())+rb'\s*;'
        need(len(re.findall(pattern,no_comments))==1)
    ns_line,=[ix for ix in (proc/'status').read_text().splitlines() if ix.startswith('NSpid:')]
    nspid=ns_line.split()[-1]
    need(nspid.isdecimal())
    stage='nginx_temporary_entry_classes'
    categories=Counter()
    tmp_fd=os.open(host,DIRECTORY)
    try:
        record=os.fstat(tmp_fd)
        need((record.st_dev,record.st_ino)==(live.st_dev,live.st_ino))
        with os.scandir(tmp_fd) as e:
            for count,entry in enumerate(e,1):
                need(count<=64)
                if entry.name=='nginx.pid' and entry.is_file(follow_symlinks=False):
                    expected=(nspid.encode(),nspid.encode()+b'\n')
                    fd=os.open(entry.name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=tmp_fd)
                    with os.fdopen(fd,'rb') as f:
                        st=os.fstat(f.fileno())
                        need(stat.S_ISREG(st.st_mode) and len(expected[0])<=st.st_size<=len(expected[1]))
                        data=f.read(st.st_size+1)
                        after=os.fstat(f.fileno())
                        need(data in expected and len(data)==st.st_size and
                             (after.st_size,after.st_mtime_ns,after.st_ctime_ns)==(st.st_size,st.st_mtime_ns,st.st_ctime_ns))
                    categories['runningNginxPidFile']+=1
                elif entry.name in parent_names.values() and entry.is_dir(follow_symlinks=False):
                    child=os.open(entry.name,DIRECTORY,dir_fd=tmp_fd)
                    try:
                        with os.scandir(child) as children:
                            categories['nginxTempDirectoriesWithEntries' if next(children,None) else 'emptyNginxTempDirectories']+=1
                    finally:
                        os.close(child)
                else:
                    categories['unclassifiedTopLevelEntries']+=1
    finally:
        os.close(tmp_fd)
    need(categories['runningNginxPidFile']==1)
    need((proc/'stat').read_bytes().rsplit(b')',1)[1].split()[19]==parts[19])
    return (uid,deployment['metadata']['uid'],cid,pid,parts[19],live.st_dev,live.st_ino),dict(categories)

def maybe_matches(match,targets):
    def resource_match(rule,target):
        parent,sep,child=target.partition('/')
        rp,rs,rc=rule.partition('/')
        return (rule=='*/*' or (rp in ('*',parent) and rs==sep and (not rs or rc in ('*',child))))
    rules=match.get('resourceRules',[])
    need(type(rules) is list)
    if not rules: return True
    for rule in rules:
        need(all(type(rule.get(name)) is list for name in ('apiGroups','apiVersions','operations','resources')))
        for scope,groups,target,verbs in targets:
            if (rule.get('scope','*') in ('*',scope) and ('*' in rule['operations'] or verbs.intersection(rule['operations']))
                and ('*' in rule['apiGroups'] or groups.intersection(rule['apiGroups']))
                and any(resource_match(resource,target) for resource in rule['resources'])):
                # Version equivalence, exclusions, selectors and match conditions are not used to dismiss a candidate.
                return True
    return False

DIRECT=[('Namespaced',{'apps','extensions'},name,{'UPDATE'})
        for name in ('deployments','deployments/scale','statefulsets','statefulsets/scale')]
CONVERGENCE=[]
for scope,groups,resources in (
    ('Namespaced',{'apps','extensions'},('replicasets','replicasets/status','controllerrevisions',
                                      'deployments/status','statefulsets/status')),
    ('Namespaced',{''},('pods','pods/binding','pods/status','pods/eviction','endpoints',
                      'persistentvolumeclaims','persistentvolumeclaims/status')),
    ('Namespaced',{'discovery.k8s.io'},('endpointslices',)),
    ('Cluster',{''},('persistentvolumes','persistentvolumes/status','nodes','nodes/status')),
    ('Cluster',{'storage.k8s.io'},('volumeattachments','volumeattachments/status')),
):
    CONVERGENCE.extend((scope,groups,name,{'CREATE','UPDATE','DELETE'}) for name in resources)

def admission(k):
    global stage
    stage='admission_policy_rules'
    items=get(k,'validatingadmissionpolicies,validatingadmissionpolicybindings,mutatingadmissionpolicies,mutatingadmissionpolicybindings')['items']
    need(type(items) is list and len(items)<=64)
    policies={}
    bindings=[]
    pins=[]
    for item in items:
        key=item['kind']
        meta=item['metadata']
        pins.append((meta['uid'],meta['resourceVersion']))
        if key in ('ValidatingAdmissionPolicy','MutatingAdmissionPolicy'):
            item_id=(key,meta['name'])
            need(item_id not in policies)
            policies[item_id]=item['spec']
        elif key in ('ValidatingAdmissionPolicyBinding','MutatingAdmissionPolicyBinding'):
            bindings.append((key.removesuffix('Binding'),item['spec']))
        else:
            raise ValueError
    possibilities=related=0
    referenced=set()
    for kind,binding in bindings:
        key=kind,binding['policyName']
        need(key in policies)
        referenced.add(key)
        policy_match=policies[key].get('matchConstraints',{})
        binding_match=binding.get('matchResources',{})
        # Both must share at least one candidate target. Conditions that further restrict a rule are ignored.
        possibilities+=any(maybe_matches(policy_match,[t]) and maybe_matches(binding_match,[t]) for t in DIRECT)
        related+=any(maybe_matches(policy_match,[t]) and maybe_matches(binding_match,[t]) for t in CONVERGENCE)
    ws=get(k,'mutatingwebhookconfiguration,validatingwebhookconfiguration')['items']
    need(type(ws) is list)
    paths=dict(policyCount=len(policies),policyBindingCount=len(bindings),unboundPolicies=len(set(policies)-referenced),
               potentiallyMatchingScaleOrControllerUpdateBindings=possibilities,
               potentiallyMatchingRelatedControllerWorkBindings=related,webhookConfigurationCount=len(ws))
    return (sorted(pins),sorted((w['metadata']['uid'],w['metadata']['resourceVersion']) for w in ws)),paths

try:
    boot=BOOT.read_text().strip()
    need(re.fullmatch('[0-9a-f-]{36}',boot) and BASE.read_text().strip()==OLD)
    with tempfile.TemporaryDirectory(prefix='imbc-k3s-limits-read-') as cache:
        k,config=local_kube(cache)
        tmp_identity,tmp=nginx_tmp(k)
        admission_pins,policy=admission(k)
        need((tmp_identity,tmp)==nginx_tmp(k) and (admission_pins,policy)==admission(k) and local_kube(cache)[1]==config)
    stage='recheck'
    need(BOOT.read_text().strip()==boot and BASE.read_text().strip()==OLD)
    print(json.dumps(dict(scope='k3s_scratch_admission_read_only',servingCompose=OLD,
        nginxEmptyDir=tmp,admission=policy,scaleAuthorized=False,writeFenceEstablished=False),sort_keys=True,separators=(',',':')))
except (OSError,ValueError,TypeError,AttributeError,RuntimeError,KeyError,IndexError,subprocess.SubprocessError):
    print('IMBC_K3S_SCRATCH_ADMISSION=refused stage='+stage)
    raise SystemExit(1)
PY
