#!/usr/bin/env python3
"""Manual on-host fixture; no DSN, password, image, URL or source-path arguments."""
from pathlib import Path
from urllib.parse import urlsplit
import fcntl, hashlib, json, os, platform, re, socket, stat, subprocess, sys, time, urllib.request

PROJECT='imbc-staging-e8f1692'
BASE=Path('/var/lib')/PROJECT
EXPECTED={'postgres','valkey','rustfs-perms','rustfs','buckets','keycloak','mailpit','migrate','api','worker','web','nginx','technical-requirements-renderer'}
LIVE={'api','worker','postgres','rustfs','mailpit','nginx','web','keycloak','valkey'}
ENV={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','HOME':'/root','LC_ALL':'C','DOCKER_HOST':'unix:///run/docker.sock'}
DOCKER='/usr/bin/docker'
phase='scope'
def require(ok,code):
    if not ok:raise RuntimeError(code)
def cmd(args,data=None):
    r=subprocess.run(args,input=data,text=True,capture_output=True,env=ENV,timeout=180)
    if r.returncode:
        if args[-3:]==['node','--input-type=module','-']:
            for line in r.stderr.splitlines():
                try:j=json.loads(line)
                except (TypeError,ValueError):continue
                if isinstance(j,dict):
                    out={k:j[k] for k in ('failed','reason','constraint') if re.fullmatch('[a-zA-Z0-9_]{1,70}',str(j.get(k,'')))}
                    if out:print(json.dumps(out),file=sys.stderr)
        raise RuntimeError('scoped command refused in '+phase)
    return r.stdout.strip()
def safe_file(p,private=False):
    s=p.lstat()
    require(p.resolve()==p and stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1,'unexpected file ownership')
    require(not(stat.S_IMODE(s.st_mode)&(0o077 if private else 0o022)),'release or private file permissions')
def safe_parents(path):
    for d in path.parents:
        a=d.lstat();require(d.resolve()==d and stat.S_ISDIR(a.st_mode) and a.st_uid==0 and not a.st_mode&0o022,'unsafe ancestor')
def machine_identity():
    path=Path('/etc/imbc-qa/expected-hostname');safe_parents(path);safe_file(path,True)
    require(stat.S_IMODE(path.stat().st_mode)==0o600 and path.stat().st_size<=255,'missing private enrollment')
    value=path.read_text(encoding='ascii').removesuffix('\n')
    require(re.fullmatch(r'(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?',value)
            and value==socket.gethostname().lower().rstrip('.'),'wrong machine identity')
def source_receipt(src,rev,names):
    # NFR-11: independent digest list supplied by the deployment from the reviewed Git revision.
    path=src.parent/'qa-source-receipt.json';head=src/'.git/HEAD'
    for p in (path,head):safe_parents(p);safe_file(p,private=p==path)
    require(path.stat().st_size<=32768 and head.read_text().strip()==rev,'invalid release identity')
    index=json.loads(path.read_bytes())
    require(set(index)=={'revision','files'} and index['revision']==rev and isinstance(index['files'],dict),'invalid source receipt')
    for name in names:
        p=src/name;safe_parents(p);safe_file(p)
        require(hashlib.sha256(p.read_bytes()).hexdigest()==index['files'].get(name),'source differs from reviewed release')
def inspect(kind,name):return json.loads(cmd([DOCKER,kind,'inspect',name]))[0]
def check_endpoints(e):
    d=urlsplit(e.get('DATABASE_URL',''))
    require(d.scheme in ('postgres','postgresql') and d.hostname=='postgres' and d.port==5432 and d.path=='/imbc' and d.username=='imbc_app' and d.password and not d.query and not d.fragment,'database scope')
    require(e.get('S3_ENDPOINT')=='http://rustfs:9000' and e.get('S3_BUCKET_FILES')=='imbc-files' and e.get('SMTP_URL')=='smtp://mailpit:1025','storage or mail scope')
def check_integrations(e):
    require(not any(e.get(k) for k in ('ADATA_API_TOKEN','ADATA_API_KEY','E_ONDIRIS_URL','EONDIRIS_URL','E_ONDIRIS_API_TOKEN','EONDIRIS_API_TOKEN','MP_SMTP_RELAY_CONFIG','MAILPIT_RELAY_CONFIG')) and
            str(e.get('ADATA_AUTOMATIC_DISPATCH_ENABLED','false')).lower()=='false' and str(e.get('MP_SMTP_RELAY_ALL','false')).lower()=='false','external integration enabled')
def check_checkpoint(work,name):
    cp=work/name
    require(cp.resolve()==cp and cp.is_dir() and cp.stat().st_uid==0 and stat.S_IMODE(cp.stat().st_mode)==0o700,'checkpoint scope')
    for f in ['checkpoint.key','checkpoint.sha256','imbc.dump.enc','keycloak.dump.enc','imbc.toc','keycloak.toc']:
        safe_file(cp/f,True);require((cp/f).stat().st_size>0,'empty checkpoint')
    lines=(cp/'checkpoint.sha256').read_text().splitlines()
    require(len(lines)==2 and 0<=time.time()-(cp/'checkpoint.sha256').stat().st_mtime<=4*3600,'checkpoint not fresh')
    for fn,line in zip(['imbc.dump.enc','keycloak.dump.enc'],lines):
        h,sep,path=line.partition('  ');require(sep and path==str(cp/fn) and re.fullmatch('[a-f0-9]{64}',h),'checkpoint manifest mismatch')
        digest=hashlib.sha256()
        with (cp/fn).open('rb') as stream:
            for piece in iter(lambda:stream.read(1<<20),b''):digest.update(piece)
        require(digest.hexdigest()==h,'checkpoint ciphertext changed')
def containers(src,rev):
    dc=[DOCKER,'compose','--project-name',PROJECT,'--project-directory',str(src),'--env-file',str(BASE/'staging.env'),'-f',str(src/'compose.yaml'),'-f',str(src/'compose.azure.yaml'),'-f',str(BASE/'staging.yaml')]
    ENV.update(IMAGE_TAG='portal-'+rev,SEED_DEMO='false')
    c=json.loads(cmd(dc+['config','--format','json']));network=PROJECT+'_default';net=c['networks']
    require(c['name']==PROJECT and set(net)=={'default'} and net['default'].get('internal') is True and net['default']['name']==network and not net['default'].get('external') and set(c['services'])==EXPECTED,'project or network mismatch')
    require(all(v.get('name')==PROJECT+'_'+k and not v.get('external') and not v.get('driver_opts') for k,v in c['volumes'].items()),'volume scope mismatch')
    actual=inspect('network',network);require(actual['Internal'] and actual['Labels']['com.docker.compose.project']==PROJECT,'network is not actually isolated')
    cid={}
    for name,svc in c['services'].items():
        require(not any(svc.get(k) for k in ['container_name','privileged','pid','ipc','cap_add','devices','extra_hosts']),'unexpected external or privileged access')
        if name=='technical-requirements-renderer':require(svc.get('network_mode')=='none' and not svc.get('networks'),'renderer has a network')
        else:require(not svc.get('network_mode') and set(svc['networks'])=={'default'} and not svc['networks']['default'],'unexpected service networks')
        want={'nginx':('18080',80),'mailpit':('18025',8025)}.get(name);ports=svc.get('ports',[])
        require(len(ports)==int(bool(want)),'unexpected published ports')
        if want:require(ports[0]['host_ip']=='127.0.0.1' and (str(ports[0]['published']),ports[0]['target'])==want,'not loopback only')
        for v in svc.get('volumes',[]):
            require((v['type']=='volume' and v['source'] in c['volumes']) or (v['type']=='bind' and Path(v['source']).is_relative_to(src) and v.get('read_only') is True),'foreign writable volume')
        e=svc.get('environment',{});check_integrations(e)
        if name in ['api','worker']:check_endpoints(e);require(svc['image']=='imbc/api:portal-'+rev,'wrong API image')
        if name=='keycloak':require(e.get('KEYCLOAK_SMTP_HOST')=='mailpit','keycloak mail scope')
        if name=='migrate':require(str(e.get('SEED_DEMO')).lower()=='false','deploy seed enabled')
        if name not in LIVE:continue
        ids=cmd([DOCKER,'ps','--no-trunc','-q','--filter','label=com.docker.compose.project='+PROJECT,'--filter','label=com.docker.compose.service='+name]).splitlines()
        require(len(ids)==1 and re.fullmatch('[a-f0-9]{64}',ids[0]),'missing or duplicate service')
        container=inspect('container',ids[0]);l=container['Config']['Labels'];wd=Path(l.get('com.docker.compose.project.working_dir',''))
        require(wd==BASE/'src' or (wd.parent.parent==BASE/'releases' and wd.name=='src' and re.fullmatch('[a-f0-9]{40}',wd.parent.name)),'foreign service working directory')
        require(l['com.docker.compose.project']==PROJECT and l['com.docker.compose.service']==name and set(container['NetworkSettings']['Networks'])=={network} and not container['HostConfig']['Privileged'],'foreign running container')
        require(l.get('com.docker.compose.project.config_files','').split(',')==list(map(str,[wd/'compose.yaml',wd/'compose.azure.yaml',BASE/'staging.yaml'])),'running service Compose files')
        b=container['HostConfig'].get('PortBindings') or {}
        require(b==({str(want[1])+'/tcp':[{'HostIp':'127.0.0.1','HostPort':want[0]}]} if want else {}),'actual host binding mismatch')
        live={p.partition('=')[0]:p.partition('=')[2] for p in container['Config']['Env']};check_integrations(live)
        if name in ['api','worker']:
            require(wd==src and container['Config']['Image']==svc['image'],'running application is not candidate')
            check_endpoints(live)
        health=container['State'].get('Health',{}).get('Status');require(not health or health=='healthy','unhealthy service')
        cid[name]=ids[0]
    # A container with a second network could proxy traffic even if Compose itself says internal.
    require(set(actual.get('Containers',{}))==set(cid.values()),'unrecognized network peer')
    return cid
def main():
    global phase
    a=sys.argv[1:];require(len(a) in (2,3) and a[0] in ('preflight','verify','apply') and re.fullmatch('[a-f0-9]{40}',a[1]),'usage: preflight|verify REVISION or apply REVISION checkpoint.XXXXXXXX')
    mode,rev=a[:2];require((mode=='apply')==(len(a)==3) and (mode!='apply' or re.fullmatch(r'checkpoint\.[A-Za-z0-9]{8}',a[2])),'explicit checkpoint required')
    require(os.geteuid()==0 and platform.system()=='Linux' and platform.machine()=='x86_64','wrong host')
    machine_identity()
    require(not any(k in os.environ for k in ('DOCKER_CONTEXT','DOCKER_HOST','COMPOSE_FILE','DATABASE_URL','S3_ENDPOINT')),'unexpected inherited environment')
    require(BASE.resolve()==BASE and BASE.is_dir() and BASE.stat().st_uid==0,'wrong project directory')
    for f in ['staging.env','staging.yaml','portal-active','run.lock']:safe_file(BASE/f,private=f.endswith('.env'))
    with (BASE/'run.lock').open('rb') as lock:
        fcntl.flock(lock.fileno(),(fcntl.LOCK_EX if mode=='apply' else fcntl.LOCK_SH)|fcntl.LOCK_NB)
        require((BASE/'portal-active').read_text().strip()==rev and not rev.startswith('7db4d11'),'unexpected or pre-checkpoint revision')
        work=BASE/'releases'/rev;src=work/'src';suite=src/'scripts/portal-qa/synthetic-catalog'
        require(src.resolve()==src and suite.resolve()==suite,'unexpected release path')
        for f in ['owner.sql','fixture.mjs','staging.py']:safe_file(suite/f)
        require(Path(__file__).resolve()==suite/'staging.py','use checked-out release tool')
        source_receipt(src,rev,['scripts/portal-qa/synthetic-catalog/'+f for f in ('fixture.mjs','staging.py','owner.sql')]+['compose.yaml','compose.azure.yaml'])
        safe_file(work/'result');require((work/'result').read_text().startswith('IMBC_PORTAL_STAGING=ok revision='+rev+' '),'release not healthy')
        if mode=='apply':phase='checkpoint';check_checkpoint(work,a[2])
        phase='compose';cid=containers(src,rev)
        phase='health';http=urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with http.open('http://127.0.0.1:18080/api/health/ready',timeout=5) as r:
            h=json.load(r);require(r.status==200 and h.get('status')=='ok' and h.get('checks') and set(h['checks'].values())=={'ok'},'unready API')
        def owners(roster,verify,probe=False):
            cmd([DOCKER,'exec','-i',cid['postgres'],'psql','-XqAt','-v','ON_ERROR_STOP=1','-v','verify_only='+str(verify).lower(),'-v','include_roster='+str(roster).lower(),'-v','probe_only='+str(probe).lower(),'-U','imbc','-d','imbc'],(suite/'owner.sql').read_text())
        def fixture(action):
            return json.loads(cmd([DOCKER,'exec','-i','-w','/app','-e','QA_ACTION='+action,'-e','QA_PROJECT='+PROJECT,'-e','QA_SCOPE=staging','-e','QA_CHECKPOINT_REV='+rev,cid['api'],'node','--input-type=module','-'],(suite/'fixture.mjs').read_text()).splitlines()[-1])
        phase='read_only_preflight';owners(False,True,True);probe=fixture('preflight')
        require(probe.get('preflight') is True and probe['privateBucket'] is True,'failed additive preflight')
        if mode=='preflight':print(json.dumps({'mode':mode,**probe}));return
        if mode=='apply':
            phase='fixture_types';owners(False,False)
            phase='application_fixture';fixture('apply')
            phase='annual_roster';owners(True,False)
        phase='verification';owners(True,True);result=fixture('verify')
        require(result.get('companies')==2 and result.get('verifiedPrivateFiles')==8 and result.get('publishedNames')==2,'incomplete fixture')
        print(json.dumps({'mode':mode,**result,'groupMappedTypes':2,'annualRoster':2,'privateCheckpointChecked':mode=='apply'}))
if __name__=='__main__':
    try:main()
    except Exception as e:
        label=str(e) if type(e) is RuntimeError and re.fullmatch(r'[a-zA-Z0-9 :_.,|()\-]{1,150}',str(e)) else type(e).__name__
        print('Scoped fixture stopped during '+phase+': '+label,file=sys.stderr);sys.exit(1)
