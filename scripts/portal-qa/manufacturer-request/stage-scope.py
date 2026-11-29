#!/usr/bin/python3 -I
"""Read-only attestations over a private stdin protocol. No SQL, subject, mail body or credentials in output."""
from pathlib import Path
from contextlib import contextmanager
import fcntl, hashlib, importlib.util, json, os, platform, re, select, signal, stat, sys, time, urllib.request

REQUEST_TTL=7.0
PROJECT='imbc-staging-e8f1692'
BASE=Path('/var/lib')/PROJECT
TOOL='scripts/portal-qa/manufacturer-request/stage-scope.py'
GUARD='scripts/portal-qa/synthetic-catalog/staging.py'
APP='http://127.0.0.1:18080'
MAIL='http://127.0.0.1:18025/dev-mail'
QA_MAILBOX='qa-imbc-mailbox@cabinet-qa.local'
UUID=r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}'
ANY_UUID=r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
STAGING_IMAGES={'api':'api','worker':'api','web':'web','keycloak':'keycloak'}
def check(v):
    if not v: raise ValueError('refused')
def digest(data):return hashlib.sha256(data).hexdigest()
def valid_bin(value):
    if not isinstance(value,str) or not re.fullmatch(r'9999999[0-9]{5}',value):return False
    v=lambda off:sum(int(n)*((i+off)%11+1) for i,n in enumerate(value[:11]))%11
    n=v(0);return (v(2) if n==10 else n)==int(value[-1])
def read_web(url):
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args):return None
    op=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
    with op.open(url,timeout=5) as r:
        data=r.read(100_001);check(r.status==200 and len(data)<=100_000);return data
def trusted_file(p):
    s=p.lstat();check(p.resolve()==p and stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022)
def trusted_parents(p):
    for d in p.parents:
        a=d.lstat();check(d.resolve()==d and stat.S_ISDIR(a.st_mode) and a.st_uid==0 and not a.st_mode&0o022)
def expected_host(path,node):
    trusted_parents(path);trusted_file(path)
    check(stat.S_IMODE(path.stat().st_mode)==0o600 and path.stat().st_size<=255)
    value=path.read_text(encoding='ascii').removesuffix('\n')
    check(re.fullmatch(r'(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?',value) and value==node.lower().rstrip('.'))
@contextmanager
def short_lock(path):
    # NFR-11: a client waiting for a browser or SSH input must not block deployments.
    end=time.monotonic()+0.5
    with path.open('rb') as handle:
        while True:
            try:fcntl.flock(handle.fileno(),fcntl.LOCK_SH|fcntl.LOCK_NB);break
            except BlockingIOError:
                check(time.monotonic()<end);time.sleep(0.025)
        try:yield
        finally:fcntl.flock(handle.fileno(),fcntl.LOCK_UN)
def current_window(locked,receipt,baseline):
    # NFR-11: Docker/SQL may stall independently of their statement timeout. Never run them under the deployment lock.
    @contextmanager
    def current():
        with locked():check(receipt()==baseline)
        yield
        with locked():check(receipt()==baseline)
    return current
@contextmanager
def teardown_after_window():
    # NFR-11: a normal SSH disconnect (HUP/TERM) must not cut a request window short.
    old=signal.pthread_sigmask(signal.SIG_BLOCK,{signal.SIGHUP,signal.SIGTERM})
    try:yield
    finally:signal.pthread_sigmask(signal.SIG_SETMASK,old)
def runtime(rev,cp):
    check(os.geteuid()==0 and platform.system()=='Linux' and platform.machine()=='x86_64')
    check(not any(k in os.environ for k in ['DOCKER_CONTEXT','DOCKER_HOST','COMPOSE_FILE','DATABASE_URL','S3_ENDPOINT']))
    check(BASE.resolve()==BASE and BASE.is_dir() and BASE.stat().st_uid==0)
    work=BASE/'releases'/rev;src=work/'src';check(src.resolve()==src)
    for f in ['run.lock','staging.yaml','staging.env','portal-active']:trusted_file(BASE/f)
    check(not (BASE/'staging.env').stat().st_mode&0o077)
    expected_host(Path('/etc/imbc-qa/expected-hostname'),platform.node())
    installed=Path('/usr/local/libexec/imbc-qa-attest')
    library=Path('/usr/local/libexec/imbc-qa-catalog-scope.py')
    for file in (installed,library,src/TOOL,src/GUARD):trusted_file(file)
    for directory in (*installed.parents,*src.parents,src):
        check(directory.resolve()==directory and directory.is_dir() and directory.stat().st_uid==0 and not directory.stat().st_mode&0o022)
    check((BASE/'portal-active').read_text().strip()==rev and Path(__file__).resolve()==installed)
    # Only execute the two fixed, administrator-reviewed installed files, never release code supplied in a request.
    check(digest(installed.read_bytes())==digest((src/TOOL).read_bytes()) and digest(library.read_bytes())==digest((src/GUARD).read_bytes()))
    sources=[TOOL,GUARD,'scripts/portal-qa/qa-target.mjs','scripts/portal-qa/owned-activation.mjs','scripts/portal-qa/manufacturer-request/stage-scope.mjs','scripts/portal-qa/manufacturer-request/run.mjs','scripts/portal-qa/manufacturer-request/profile.mjs','scripts/portal-qa/browser.mjs','compose.yaml','compose.azure.yaml']
    sources += ['scripts/portal-qa/observer-invitation.mjs', 'scripts/portal-qa/lps-director.mjs', 'scripts/portal-qa/lps-director-flow.mjs', 'apps/api/src/modules/health/health.controller.ts', 'apps/api/src/modules/health/qa-instance.ts']
    for f in sources:
        trusted_file(src/f)
        for directory in (src/f).parents:
            check(directory.resolve()==directory and directory.is_dir() and directory.stat().st_uid==0 and not directory.stat().st_mode&0o022)
    pointer=BASE/'portal-active';result=work/'result';head=src/'.git/HEAD'
    # NFR-11: use deployment-owned evidence; do not run Git or load repository config as root.
    def receipt():
        for p in (pointer,result,head):
            trusted_parents(p);trusted_file(p)
        check(all(p.stat().st_size<8192 for p in (pointer,result,head)))
        check(pointer.read_text().strip()==rev and head.read_text().strip()==rev and
              result.read_text().startswith('IMBC_PORTAL_STAGING=ok revision='+rev+' '))
        return tuple((p.stat().st_ino,p.stat().st_ctime_ns) for p in (pointer,result,head))
    baseline=receipt()
    spec=importlib.util.spec_from_file_location('catalog_scope',library);mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
    mod.source_receipt(src,rev,sources);mod.check_checkpoint(work,cp);cids=mod.containers(src,rev)
    dc=[mod.DOCKER,'compose','--project-name',PROJECT,'--project-directory',str(src),'--env-file',str(BASE/'staging.env'),'-f',str(src/'compose.yaml'),'-f',str(src/'compose.azure.yaml'),'-f',str(BASE/'staging.yaml')]
    services=json.loads(mod.cmd(dc+['config','--format','json']))['services']
    for svc,cid in cids.items():
        row=mod.inspect('container',cid);image=services[svc]['image'];labels=row['Config']['Labels']
        check(row['Name']=='/'+PROJECT+'-'+svc+'-1' and row['State']['Running'] and not row['State']['Restarting'] and
              row['Config']['Image']==image and row['Image']==mod.inspect('image',image)['Id'] and re.fullmatch(r'sha256:[a-f0-9]{64}',row['Image']))
        if svc in STAGING_IMAGES:check(image=='imbc/'+STAGING_IMAGES[svc]+':portal-'+rev and labels['com.docker.compose.project.working_dir']==str(src))
        env=dict(x.split('=',1) for x in row['Config']['Env'] if '=' in x)
        if svc in ('api','worker'):
            check(env.get('PUBLIC_URL')==APP and env.get('DEV_FIXED_OTP_ENABLED','false')=='false' and not env.get('ADATA_API_TOKEN') and not env.get('E_ONDIRIS_URL') and env.get('OIDC_ISSUER')==APP+'/kc/realms/imbc')
            if svc=='worker':check(env.get('ADATA_MONTHLY_LIMIT','0')=='0')
        if svc=='mailpit':check(env.get('MP_WEBROOT','').rstrip('/')=='/dev-mail')
        if svc=='keycloak':check(env.get('KEYCLOAK_SMTP_HOST')=='mailpit' and env.get('KEYCLOAK_SMTP_PORT','1025')=='1025' and env.get('KEYCLOAK_SMTP_FROM')=='no-reply@imbc.local' and env.get('KC_HOSTNAME')==APP+'/kc')
    ready=json.loads(read_web(APP+'/api/health/ready'));check(ready.get('status')=='ok' and set(ready['checks'].values())=={'ok'})
    def sql(db,stmt,params):
        check(db in ('imbc','keycloak'))
        flags=[]
        for k,v in params.items():check(re.fullmatch('[a-z]+',k) and isinstance(v,str) and len(v)<=150);flags+=['-v',k+'='+v]
        result=mod.cmd([mod.DOCKER,'exec','-i',cids['postgres'],'psql','-XqAt','-v','ON_ERROR_STOP=1',*flags,'-U','imbc','-d',db],
                       "BEGIN READ ONLY;SET LOCAL statement_timeout='4s';"+stmt+";ROLLBACK;")
        return result
    api=cids['api']
    check(re.fullmatch('[a-f0-9]{64}',api))
    def instance():
        row=mod.inspect('container',api)
        check(row['Id']==api and row['State']['Running'] and not row['State']['Restarting'] and row['Config']['Hostname']==api[:12])
        return digest(('imbc-qa-instance-v1:'+api[:12]).encode('ascii'))
    locked=lambda:short_lock(BASE/'run.lock')
    @contextmanager
    def pin():
        with locked():check(receipt()==baseline);yield
    return current_window(locked,receipt,baseline),sql,instance,pin
def configured_mailbox(sql):
    row=json.loads(sql('imbc',"""select json_build_object('count',count(*),'value',min(notification_mailbox))
      from organizations where type='imbc'""",{}))
    check(row['count']==1 and row['value'] in (None,QA_MAILBOX))
    return row['value']
def main_facts(sql):
    check(sql('imbc',"""select not exists(select 1 from user_accounts where email !~* '@[^@]+[.]local$') and
        (select count(*)=1 from dictionary_entry e join dictionary d on d.id=e.dictionary_id join dictionary_entry g on g.id=e.parent_entry_id join dictionary gd on gd.id=g.dictionary_id
         where d.code='commodity_type' and e.code='qa_synthetic_alpha_v1' and gd.code='commodity_group' and g.code='A' and e.retired_at is null and g.retired_at is null)""",{})=='t')
    check(sql('keycloak',"""select count(*)=1 and bool_and(r.enabled) from realm r where r.name='imbc'""",{})=='t')
    return configured_mailbox(sql)
def identity(run,bin):
    check(isinstance(run,str) and re.fullmatch(UUID,run) and valid_bin(bin))
    return {'run':run,'bin':bin,'email':'qa-manufacturer-'+run+'@cabinet-qa.local','name':'Portal QA SYNTHETIC Manufacturer '+run}
ACCOUNT_FROM="from user_accounts u join organizations o on o.id=u.organization_id"
ACCOUNT_SCOPE="u.email=:'email' and u.role='manufacturer' and o.type='manufacturer' and o.name=:'name' and o.bin=:'bin'"
OWN_ACCOUNT=ACCOUNT_FROM+" where "+ACCOUNT_SCOPE
OWN=ACCOUNT_FROM+" join manufacturer_profile p on p.organization_id=o.id where "+ACCOUNT_SCOPE
KC="from user_entity k join realm r on r.id=k.realm_id where r.name='imbc' and r.enabled and lower(k.username)=:'email' and lower(k.email)=:'email'"
STAMP="encode(sha256(convert_to(%s,'UTF8')),'hex')=:'hash'"
def absent(sql,p):
    return sql('imbc',"""select not exists(select from organizations where bin=:'bin' or lower(name)=lower(:'name')) and
      not exists(select from user_accounts where lower(email)=:'email' or id=:'run'::uuid) and not exists(select from manufacturer_profile where id=:'run'::uuid)
      and not exists(select from organizations where id=:'run'::uuid)""",p)=='t' and sql('keycloak',"""select not exists(select from user_entity k join realm r on r.id=k.realm_id where r.name='imbc' and (lower(k.username)=:'email' or lower(k.email)=:'email' or k.id=:'run'))""",p)=='t'
def subject(sql,p,hashed):
    check(isinstance(hashed,str) and re.fullmatch('[0-9a-f]{64}',hashed));p={**p,'hash':hashed}
    # Public registration commits the identity and its audit only. The first manufacturer
    # login creates the profile, so pre-activation proof must not join that future row.
    invited=("select count(*)=1 "+OWN_ACCOUNT+
      " and u.state='invited' and u.last_sign_in_at is null and u.credentials_changed_at is null and u.inactive_since is null"+
      " and not exists(select from manufacturer_profile p where p.organization_id=o.id)"+
      " and exists(select from audit_entries a where a.user_id=u.id and a.organization_id=o.id and a.action='registration.created'"+
      " and a.object_type='organization' and a.object_id=o.id::text and a.outcome='ok') and "+STAMP%'u.idp_subject')
    return sql('imbc',invited,p)=='t' and sql('keycloak',"select count(*)=1 "+KC+" and k.enabled and "+STAMP%'k.id'+" and not exists(select from credential c where c.user_id=k.id and c.type='password') and exists(select from user_required_action a where a.user_id=k.id and a.required_action='UPDATE_PASSWORD')",p)=='t'
def settle_notices(read,expected_mailbox):
    check(expected_mailbox in (0,1))
    keys=('manufacturerMessages','operatorMessages','otherManufacturerMessages','imbcMailboxMessages')
    deadline=time.monotonic()+12
    while True:
        row=read()
        maker,operator,other,mailbox=(row[k] for k in keys)
        # A committed subset may briefly lag SMTP. Duplicates, an extra recipient,
        # a foreign rule, or a missing owned target are terminal, even during that lag.
        check(row['targets']==1 and 0<=maker<=3 and 0<=operator<=1 and other==0
              and 0<=mailbox<=expected_mailbox and row['all']==maker+operator+mailbox
              and row['distinctRecipients']==maker)
        if (maker,operator,mailbox)==(3,1,expected_mailbox):
            return {k:row[k] for k in keys}
        remaining=deadline-time.monotonic()
        check(remaining>0)
        time.sleep(min(0.25,remaining))
def counts(sql,p,req,mailbox):
    check(isinstance(req,str) and re.fullmatch(ANY_UUID,req) and mailbox in (None,QA_MAILBOX))
    check(configured_mailbox(sql)==mailbox)
    p={**p,'req':req,'contactb':'qa-contact-2-'+p['run']+'@cabinet-qa.local',
       'contactc':'qa-contact-3-'+p['run']+'@cabinet-qa.local','mailbox':mailbox or ''}
    stmt="""with target as (select q.id from operator_request q join operator_request_party party on party.operator_request_id=q.id join user_accounts op on op.id=party.sender_user_id and op.organization_id=party.operator_organization_id join organizations oo on oo.id=op.organization_id
      where op.email='operator@operator.local' and op.role='operator' and oo.type='operator' and q.id=:'req'::uuid and q.free_text='SYNTHETIC private inquiry '||:'run' and q.reply='SYNTHETIC private manufacturer reply '||:'run' and q.status='closed'
      and (q.profile_id,q.manufacturer_organization_id) in (select p.id,o.id """+OWN+""")), notices as (select n.* from target q join request_operation x on x.operator_request_id=q.id join notification n on n.related_object_id=x.id and n.related_object_type='request_operation')
      select json_build_object('targets',(select count(*) from target),'all',count(*),'manufacturerMessages',count(*) filter(where rule_code='NOT-13' and recipient_email in (:'email',:'contactb',:'contactc')),
      'distinctRecipients',count(distinct recipient_email) filter(where rule_code='NOT-13' and recipient_email in (:'email',:'contactb',:'contactc')),
      'operatorMessages',count(*) filter(where rule_code='NOT-14' and recipient_email='operator@operator.local'),
      'imbcMailboxMessages',count(*) filter(where rule_code='NOT-13' and :'mailbox'<>'' and recipient_email=:'mailbox'),
      'otherManufacturerMessages',count(*) filter(where recipient_email='manufacturer@demo.local')) from notices"""
    return settle_notices(lambda:json.loads(sql('imbc',stmt,p)),int(mailbox is not None))
def observer(sql,data):
    check(set(data)=={'op','run','account','organization','hash'} and data['op']=='observer')
    for k in ('account','organization'):check(isinstance(data[k],str) and re.fullmatch(ANY_UUID,data[k]))
    check(isinstance(data['run'],str) and re.fullmatch(UUID,data['run']))
    check(isinstance(data['hash'],str) and re.fullmatch('[a-f0-9]{64}',data['hash']))
    args={k:data[k] for k in ('account','organization','hash')}
    args.update(email='qa-observer-'+data['run']+'@auth-qa.local',name='Portal QA SYNTHETIC Observer '+data['run'])
    return sql('imbc',"""select count(*)=1 from user_accounts u join organizations o on o.id=u.organization_id
      where u.id=:'account'::uuid and o.id=:'organization'::uuid and u.email=:'email' and u.full_name=:'name'
      and u.role='observer' and o.type='observer' and o.name='Наблюдатель (демо)' and u.state='invited'
      and u.last_sign_in_at is null and encode(sha256(convert_to(u.idp_subject,'UTF8')),'hex')=:'hash'""",args)=='t'

def scope_header(data):
    check(isinstance(data,dict) and set(data)=={'revision','checkpoint'})
    rev,cp=data['revision'],data['checkpoint']
    check(isinstance(rev,str) and re.fullmatch('[a-f0-9]{40}',rev) and not rev.startswith(('7db4d11','f0e9eced')))
    check(isinstance(cp,str) and re.fullmatch(r'checkpoint[.][a-zA-Z0-9]{8}',cp))
    return rev,cp

def protocol(sql,ask,send,current,instance,load=read_web,*,pin=None):
    hello=ask()
    with current():
        check(set(hello)=={'op','case','web','mail','instance'} and hello['case'] in ('browser','observer','manufacturer') and hello['op']=='hello' and all(isinstance(hello[k],str) and re.fullmatch('[a-f0-9]{64}',hello[k]) for k in ['web','mail','instance']))
        check(hello['instance']==instance())
    keys=load(APP+'/kc/realms/imbc/protocol/openid-connect/certs');check(json.loads(keys)['keys'] and digest(keys)==hello['web'])
    messages=json.loads(load(MAIL+'/api/v1/search?query=to%3Aoperator%40operator.local&start=0&limit=10')).get('messages') or []
    check(any(digest(x['ID'].encode())==hello['mail'] and any(a['Address'].lower()=='operator@operator.local' for a in x['To']) for x in messages))
    with current():
        mailbox=main_facts(sql)
    send({'ready':True,'imbcMailbox':mailbox is not None});p=None;proof=False
    while True:
        data=ask();op=data.get('op')
        if op=='close' and set(data)=={'op'}:send({'closed':True});return
        if op=='pin':
            check(pin is not None and set(data)=={'op','instance','nonce'} and data['instance']==hello['instance'] and
                  isinstance(data['nonce'],str) and re.fullmatch('[a-f0-9]{32}',data['nonce']))
            # Confirm the Docker identity outside the lock. The root release receipt is checked atomically on pin.
            with current():check(instance()==hello['instance'])
            until=time.monotonic()+REQUEST_TTL
            with teardown_after_window(),pin():
                try:
                    send({'pinned':data['nonce']})
                    done=ask(until);check(time.monotonic()<until and done=={'op':'done','nonce':data['nonce']})
                except Exception:
                    # An interrupted POST may already be executing. Keep the bounded window; never claim completion.
                    remaining=until-time.monotonic()
                    if remaining>0:time.sleep(remaining)
                    raise
            send({'released':True});continue
        with current():
            if op=='verify' and set(data)=={'op','instance'}:
                check(data['instance']==hello['instance']==instance());reply={'ok':True}
            elif op=='observer' and hello['case']=='observer' and not proof:
                proof=observer(sql,data);reply={'ok':proof}
            elif op=='absent' and hello['case']=='manufacturer' and p is None and set(data)=={'op','run','bin'}:
                proposed=identity(data['run'],data['bin']);ok=absent(sql,proposed)
                if ok:p=proposed
                reply={'ok':ok}
            elif op=='subject' and p is not None and not proof and set(data)=={'op','hash'}:
                proof=subject(sql,p,data['hash']);reply={'ok':proof}
            elif op=='counts' and p is not None and proof and set(data)=={'op','request'}:reply=None
            else:raise ValueError('unknown operation')
        if reply is None:
            def guarded_sql(*args):
                with current():return sql(*args)
            reply=counts(guarded_sql,p,data['request'],mailbox)
        send(reply)
def main():
    check(len(sys.argv)==1);sys.dont_write_bytecode=True;signal.alarm(900);end=time.monotonic()+900
    incoming=sys.stdin.fileno();outgoing=sys.stdout.fileno();buf=bytearray()
    os.set_blocking(incoming,False);os.set_blocking(outgoing,False)
    def ask(until=None):
        deadline=min(end,until if until is not None else end)
        while b'\n' not in buf:
            left=deadline-time.monotonic();check(left>0 and len(buf)<600 and select.select([incoming],[],[],left)[0])
            chunk=os.read(incoming,600-len(buf));check(chunk);buf.extend(chunk)
        check(time.monotonic()<deadline)
        frame,_,remaining=buf.partition(b'\n');buf[:]=remaining
        parsed=json.loads(frame);check(isinstance(parsed,dict));return parsed
    def send(answer):
        data=json.dumps(answer,separators=(',',':')).encode('ascii')+b'\n'
        # The SSH peer cannot hold a request pin by ceasing to read its stdout.
        check(len(data)<500 and select.select([],[outgoing],[],0.25)[1] and os.write(outgoing,data)==len(data))
    rev,cp=scope_header(ask());current,sql,instance,pin=runtime(rev,cp)
    @contextmanager
    def within_alarm():
        check(end-time.monotonic()>REQUEST_TTL+1)
        with pin():yield
    protocol(sql,ask,send,current,instance,pin=within_alarm)
if __name__=='__main__':
    try:main()
    except Exception:print('{"refused":true}',flush=True);sys.exit(1)
