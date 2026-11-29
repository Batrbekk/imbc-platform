#!/usr/bin/env python3
"""Run a new disposable PostgreSQL 18/RustFS cohort; no existing database, port, volume or secrets accepted."""
from pathlib import Path
import json, os, re, secrets, subprocess, sys, time, tempfile, shutil

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
IMAGE = 'imbc/api:portal-test-local'
def shell(args, *, data=None, env=None, check=True):
    p = subprocess.run(args, input=data, text=True, capture_output=True, env=env, timeout=180)
    if check and p.returncode:
        # Only the runner deliberately emits machine-readable, credential-free failure details.
        for line in p.stderr.splitlines():
            try:
                msg = json.loads(line)
                if isinstance(msg,dict) and re.fullmatch('[a-z_]+',msg.get('failed','')):
                    print('Fixture failure:',json.dumps(msg),file=sys.stderr)
            except (ValueError,TypeError): pass
        safe_msg=re.search(r'(?:ERROR:\s+)([0-9A-Z]{5}):',p.stderr)
        stage=('sql '+(data or '').strip().splitlines()[0][:19].split(' values')[0] if 'psql' in args else ('migrate' if 'dist/database/migrate.js' in args else ('bootstrap' if 'CreateBucketCommand' in (data or '') else 'process')))
        if 'array is unique' in p.stderr:stage+=' unique'
        raise RuntimeError('operation failed: '+stage+' '+str(p.returncode)+((' SQLSTATE '+safe_msg.group(1)) if safe_msg else ''))
    return p
def docker(*args, **kwargs):return shell(['docker',*args],**kwargs)
def wait(check):
    for i in range(35):
        if check():return
        time.sleep(0.4)
    raise RuntimeError('isolated service did not start')
def main():
    fresh=sys.argv[1:]==['--fresh']
    if sys.argv[1:] not in ([],['--fresh']) or any(k in os.environ for k in ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_CONFIG']):raise RuntimeError('local Docker Desktop only')
    if docker('context','show').stdout.strip()!='desktop-linux' or not docker('context','inspect','desktop-linux','--format','{{.Endpoints.docker.Host}}').stdout.strip().startswith('unix://'):raise RuntimeError('not local Docker Desktop')
    for im in ['postgres:18-alpine','rustfs/rustfs:latest',IMAGE]:docker('image','inspect',im,'--format','{{.Id}}')
    project='portalqa_'+secrets.token_hex(6); old=set(docker('network','ls','--format','{{.Name}}').stdout.splitlines())
    if project in old:raise RuntimeError('refusing to reuse any network')
    tag=['--label','imbc.qa.cohort='+project];netopts=['--network',project]
    pg=project+'-pg';rust=project+'-s3';api=project+'-api';created=[]
    private=Path(tempfile.mkdtemp(prefix='imbc-portal-objects-'))
    def envfile(name,values):
        path=private/name;fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'w') as f:
            for k,v in values.items():f.write(k+'='+v+'\n')
        return str(path)
    owner,app,key,secret=(secrets.token_hex(24) for _ in range(4))
    pg_env=envfile('db',dict(POSTGRES_DB='imbc',POSTGRES_USER='imbc',POSTGRES_PASSWORD=owner,DB_APP_PASSWORD=app,KEYCLOAK_DB_PASSWORD=secrets.token_hex(24)))
    rs_env=envfile('objects',dict(RUSTFS_ACCESS_KEY=key,RUSTFS_SECRET_KEY=secret,RUSTFS_VOLUMES='/data',RUSTFS_CONSOLE_ENABLE='false'))
    def dburl(role,pw):return 'postgres://'+role+':'+pw+'@postgres:5432/imbc'
    db_env=envfile('migrate',dict(DATABASE_URL=dburl('imbc',owner),DB_APP_ROLE='imbc_app'))
    app_env=envfile('api',dict(DATABASE_URL=dburl('imbc_app',app),SMTP_URL='smtp://mailpit:1025',S3_ENDPOINT='http://rustfs:9000',S3_REGION='us-east-1',
        S3_BUCKET_FILES='imbc-files',S3_ACCESS_KEY=key,S3_SECRET_KEY=secret,QA_SCOPE='isolated-local',QA_PROJECT=project))
    def container(name,*args):
        if docker('container','inspect',name,check=False).returncode==0:raise RuntimeError('refusing pre-existing container')
        docker('run','--pull=never','-d','--name',name,*tag,*netopts,*args)
        created.append(name)
    def owner_sql(q,flags=()):
        p=docker('exec','-i',pg,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose',*flags,'-U','imbc','-d','imbc',data=q)
        return p.stdout.strip()
    def runner(action,source=None):
        p=docker('exec','-i','-w','/app','-e','QA_ACTION='+action,api,'node','--input-type=module','-',data=source or (HERE/'fixture.mjs').read_text())
        receipt=json.loads(p.stdout.strip().splitlines()[-1]);assert (receipt.get('preflight') is True if action=='preflight' else receipt.get('verifiedPrivateFiles')==8);return receipt
    def types_roster(roster,verify=False):
        owner_sql((HERE/'owner.sql').read_text(),['-v','verify_only='+str(verify).lower(),'-v','include_roster='+str(roster).lower()])
    sentinel="""select md5(jsonb_build_object('org',(select to_jsonb(o) from organizations o where o.name='QA rehearsal sentinel'),
        'refs',(select jsonb_agg(to_jsonb(e) order by e.id) from dictionary_entry e where e.code not like 'qa_synthetic_%'),
        'translations',(select jsonb_agg(to_jsonb(t) order by t.dictionary_entry_id,t.language) from dictionary_entry_translation t
          join dictionary_entry e on e.id=t.dictionary_entry_id where e.code not like 'qa_synthetic_%'))::text)"""
    totals="select concat_ws(':',(select count(*) from organizations),(select count(*) from user_accounts),(select count(*) from audit_entries),(select count(*) from review_decision),(select count(*) from file_version),(select count(*) from agar_program_participant),(select count(*) from dictionary_entry))"
    try:
        docker('network','create','--internal',*tag,project)
        print('Created brand-new internal Docker network, starting clean PostgreSQL/RustFS.',flush=True)
        container(pg,'--network-alias','postgres','--tmpfs','/var/lib/postgresql:rw','-v',str(REPO/'infrastructure/postgres/init.sql')+':/docker-entrypoint-initdb.d/10-init.sql:ro','--env-file',pg_env,'postgres:18-alpine')
        container(rust,'--network-alias','rustfs','--tmpfs','/data:rw,uid=10001,gid=10001,mode=0777','--env-file',rs_env,'rustfs/rustfs:latest')
        wait(lambda:docker('exec',pg,'pg_isready','-U','imbc','-h','127.0.0.1','-d','imbc',check=False).returncode==0)
        m=docker('run','--rm','--pull=never',*tag,*netopts,'--env-file',db_env,'--entrypoint','node',IMAGE,'dist/database/migrate.js')
        # Load only checked-in reference dictionaries, without importing companies or a snapshot.
        init="""import {loadReferenceDirectory,REFERENCE_DATA_DIR} from './dist/database/reference-data.js';import path from 'node:path';import {drizzle} from 'drizzle-orm/node-postgres';import pg from 'pg'; const p=new pg.Pool({connectionString:process.env.DATABASE_URL});try{await loadReferenceDirectory(drizzle(p,{casing:'snake_case'}),path.join(REFERENCE_DATA_DIR,'provisional'),'provisional')}finally{await p.end()}"""
        docker('run','-i','--rm','--pull=never',*tag,*netopts,'--env-file',db_env,'--entrypoint','node',IMAGE,'--input-type=module','-',data=init)
        owner_sql("insert into organizations(type,name) select 'imbc','QA rehearsal IMBC' where not exists(select from organizations where type='imbc');insert into organizations(type,name) values('manufacturer','QA rehearsal sentinel')")
        container(api,'--env-file',app_env,'--entrypoint','node',IMAGE,'-e','setInterval(()=>{},60000)')
        # Docker network and both credentials exist only inside this rehearsal.
        bootstrap="""import{S3Client,CreateBucketCommand}from'@aws-sdk/client-s3';const e=process.env,c=new S3Client({endpoint:e.S3_ENDPOINT,region:e.S3_REGION,forcePathStyle:true,credentials:{accessKeyId:e.S3_ACCESS_KEY,secretAccessKey:e.S3_SECRET_KEY}});try{await c.send(new CreateBucketCommand({Bucket:e.S3_BUCKET_FILES}))}finally{c.destroy()}"""
        docker('exec','-i',api,'node','--input-type=module','-',data=bootstrap)
        original=owner_sql(sentinel)
        owner_sql((HERE/'owner.sql').read_text(),['-v','verify_only=true','-v','include_roster=false','-v','probe_only=true'])
        if not runner('preflight').get('privateBucket'):raise RuntimeError('preflight failed')
        types_roster(False)
        # Prove a collision on the LAST reserved key cannot alter it or cause the first seven puts.
        collision="""import {S3Client,PutObjectCommand,GetObjectCommand,ListObjectsV2Command,DeleteObjectCommand} from '@aws-sdk/client-s3';
          const e=process.env,c=new S3Client({endpoint:e.S3_ENDPOINT,region:e.S3_REGION,forcePathStyle:true,credentials:{accessKeyId:e.S3_ACCESS_KEY,secretAccessKey:e.S3_SECRET_KEY}});
          const p={Bucket:e.S3_BUCKET_FILES,Key:'bd88b183-a11c-4ec7-9dd0-000000000233'}, body='Synthetic object for local collision test only';
          if(e.QA_SCOPE!=='isolated-local'||!/^portalqa_[a-f0-9]{12}$/.test(e.QA_PROJECT))throw Error('local only');
          try{if(e.QA_COLLISION==='make')await c.send(new PutObjectCommand({...p,IfNoneMatch:'*',Body:body,Metadata:{fixture:'foreign-rehearsal-only'}}));
            else{const r=await c.send(new GetObjectCommand(p)),l=await c.send(new ListObjectsV2Command({Bucket:p.Bucket}));
            if(l.KeyCount!==1||r.Metadata.fixture!=='foreign-rehearsal-only'||await r.Body.transformToString()!==body)throw Error('overwrote foreign object');
            await c.send(new DeleteObjectCommand(p));}}finally{c.destroy()}"""
        docker('exec','-i','-e','QA_COLLISION=make',api,'node','--input-type=module','-',data=collision)
        before_collision=owner_sql(totals)
        rejected=docker('exec','-i','-w','/app','-e','QA_ACTION=apply',api,'node','--input-type=module','-',data=(HERE/'fixture.mjs').read_text(),check=False)
        if not rejected.returncode or not any('foreign_or_changed_object' in l for l in rejected.stderr.splitlines()) or before_collision!=owner_sql(totals):raise RuntimeError('foreign key did not stop writes')
        docker('exec','-i','-e','QA_COLLISION=check',api,'node','--input-type=module','-',data=collision)
        print('Running the actual submission, expert review, publication and private-file checks.',flush=True)
        if not fresh:
            # Reproduce the immutable candidate actually applied to staging, not an emulation or DB dump.
            previous=shell(['git','-C',str(REPO),'show','f0e9eced7939e1129876fa9e503c7834cb663ec4:scripts/portal-qa/synthetic-catalog/fixture.mjs']).stdout
            runner('apply',previous);types_roster(True)
            if runner('preflight').get('nameUpgradesNeeded')!=2:raise RuntimeError('legacy state not recognized')
            baseline_sql="""select md5(jsonb_agg(to_jsonb(m) order by m.id)::text) from main_information m join review_assignment_section rs on rs.section_revision_id=m.section_revision_id
              join review_assignment a on a.id=rs.review_assignment_id where a.submission_mode='initial'"""
            immutable=owner_sql(baseline_sql)
            # A human draft in another section of BETA must stop before names, audit or actor states of ALPHA change.
            scratch='bd88b183-a11c-4ec7-9dd0-000000000099'
            beta='bd88b183-a11c-4ec7-9dd0-000000000202'
            owner_sql(f"""begin;insert into section_revision(id,profile_section_id,organization_id,revision_number)
              select '{scratch}',s.id,s.organization_id,2 from profile_section s where s.profile_id='{beta}' and s.kind='contacts';
              update profile_section set working_revision_id='{scratch}' where profile_id='{beta}' and kind='contacts';commit;""")
            after_draft=owner_sql(totals)
            refused=docker('exec','-i','-w','/app','-e','QA_ACTION=apply',api,'node','--input-type=module','-',data=(HERE/'fixture.mjs').read_text(),check=False)
            if not refused.returncode or 'foreign_profile_change' not in refused.stderr or after_draft!=owner_sql(totals):raise RuntimeError('foreign draft changed on upgrade')
            if owner_sql("select count(*) from user_accounts where state='active'")!='0':raise RuntimeError('actors activated on collision')
            owner_sql(f"""begin;update profile_section set working_revision_id=null where profile_id='{beta}' and kind='contacts' and working_revision_id='{scratch}';
              update section_revision set state='superseded' where id='{scratch}' and state='working';commit;""")
        result=runner('apply');types_roster(True);types_roster(True,True)
        if not fresh:
            if owner_sql(baseline_sql)!=immutable:raise RuntimeError('original Main was edited')
            if owner_sql("select count(*) from review_assignment where submission_mode='verified_changes' and close_reason='review_result'")!='2':raise RuntimeError('missing new expert reviews')
            if owner_sql("select count(*) from review_assignment a join review_assignment_section s on s.review_assignment_id=a.id where a.submission_mode='verified_changes' and s.review_required")!='2':raise RuntimeError('unexpected review scope')
        if result.get('publishedNames')!=2 or runner('preflight').get('nameUpgradesNeeded')!=0:raise RuntimeError('both catalog display names must be current')

        rollup=owner_sql("select count(*),count(distinct v.region),count(distinct v.commodity_groups[1]),count(distinct a.status) from catalog_visible v join agar_program_participant a on a.profile_id=v.profile_id and a.program_year=2026 where catalog_projection_current(v.profile_id)")
        if rollup!='2|2|2|2':raise RuntimeError('unexpected annual roster, group or region coverage')
        counts=owner_sql(totals);again=runner('verify');unchanged=runner('apply');types_roster(True)
        if not (result==again==unchanged and counts==owner_sql(totals) and original==owner_sql(sentinel)):raise RuntimeError('rerun changed existing rows or generated duplicates')
        print(json.dumps({**result,'annualRoster':2,'groupMappedTypes':2,'unchangedSentinelAndSharedDictionaries':True,'idempotentRerun':True,'foreignObjectCollisionPreserved':True,'legacyUpgradeAndForeignDraft':not fresh}),flush=True)
    finally:
        for name in reversed(created):
            if docker('inspect','--format','{{index .Config.Labels "imbc.qa.cohort"}}',name,check=False).stdout.strip()==project:
                docker('rm','-f','-v',name,check=False)
        if docker('network','inspect','--format','{{index .Labels "imbc.qa.cohort"}}',project,check=False).stdout.strip()==project:docker('network','rm',project,check=False)
        shutil.rmtree(private)
if __name__=='__main__':
    try:main()
    except Exception as e:print('Rehearsal stopped:',e,file=sys.stderr);sys.exit(1)
