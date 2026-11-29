// Exclusive QA browser writes only. This adapter performs named, read-only staging attestations.
import {createHash} from 'node:crypto';
import {createStageRequestSupervisor,stagingTarget} from '../qa-target.mjs';
import {spawn,spawnSync} from 'node:child_process';
import {lstatSync,realpathSync,readFileSync,accessSync,constants} from 'node:fs';
import {dirname,isAbsolute,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {get} from 'node:http';

const project='imbc-staging-e8f1692';
const app='http://127.0.0.1:18080',mail='http://127.0.0.1:18025/dev-mail';
const receiptUrl=app+'/api/health/qa-instance';
const relative='scripts/portal-qa/manufacturer-request/stage-scope.py';
const repo=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const runUuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const sha=b=>createHash('sha256').update(b).digest('hex');
const check=ok=>{if(!ok)throw Error('Staging manufacturer scope refused');};
function privateFile(path){
  check(isAbsolute(path)&&realpathSync(path)===path);const st=lstatSync(path);
  check(st.isFile()&&st.uid===process.getuid()&&st.nlink===1&&!(st.mode&0o077));return path;
}
function readLoopback(url){
  check(url===receiptUrl||url.startsWith(app+'/kc/')||url.startsWith(mail+'/api/v1/search?'));
  return new Promise((resolve,reject)=>{
    const req=get(url,{agent:false,timeout:5000},res=>{
      const chunks=[];let size=0;
      res.on('data',part=>{size+=part.length;if(size>100000)res.destroy(new Error('Oversized proof'));else chunks.push(part);});
      res.on('error',()=>reject(new Error('Loopback proof refused')));
      res.on('end',()=>res.statusCode===200?resolve(Buffer.concat(chunks)):reject(new Error('Loopback proof refused')));
    });req.on('timeout',()=>req.destroy());req.on('error',()=>reject(new Error('Loopback proof unavailable')));
  });
}
function command(path,args){
  const r=spawnSync(path,args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:8000,maxBuffer:65000});
  check(r.status===0);return [r.stdout,r.stderr];
}
function readMaster(ptr,host){
  const socket=readFileSync(privateFile(ptr),'utf8').trim();check(isAbsolute(socket)&&socket.length<105);
  const st=lstatSync(socket);check(st.isSocket()&&st.uid===process.getuid()&&!(st.mode&0o077));
  const opts=['-T','-S',socket,'-o','BatchMode=yes','-o','PasswordAuthentication=no','-o','ProxyCommand=/usr/bin/false','-o','StrictHostKeyChecking=yes','-o','LogLevel=ERROR'];
  const ctl=command('/usr/bin/ssh',[...opts,'-O','check',host]),pid=ctl.join('').match(/^Master running \(pid=(\d+)\)/m)?.[1];check(pid);
  // OpenSSH multiplexing trusts the supplied socket, irrespective of the destination passed to -O.
  const cmd=command('/bin/ps',['-p',pid,'-o','command='])[0].trim().split(/\s+/);
  check(/(^|\/)ssh$/.test(cmd[0]) && cmd.at(-1)===host);
  return {pid,opts,socket,host,stamp:st.dev+':'+st.ino};
}
function checkListeners(pid){
  const names=command('/usr/sbin/lsof',['-nP','-a','-p',pid,'-iTCP:18080,18025','-sTCP:LISTEN','-Fn'])[0].split('\n').filter(x=>x.startsWith('n')).map(x=>x.slice(1));
  check(['127.0.0.1:18080','127.0.0.1:18025'].every(a=>names.includes(a))&&names.every(s=>/^(127\.0\.0\.1|\[::1\]):(18080|18025)$/.test(s)));
}
export function bindStageTransports(e,probe=readMaster,ports=checkListeners){
  const brokerHost=stagingTarget(e.PORTAL_STAGE_SSH_TARGET),brokerPtr=e.PORTAL_STAGE_SSH_SOCKET_FILE;
  const split=e.PORTAL_STAGE_TUNNEL_TARGET!==undefined||e.PORTAL_STAGE_TUNNEL_SOCKET_FILE!==undefined;
  const tunnelHost=split?stagingTarget(e.PORTAL_STAGE_TUNNEL_TARGET):brokerHost;
  const tunnelPtr=split?e.PORTAL_STAGE_TUNNEL_SOCKET_FILE:brokerPtr;
  if(split)check(typeof tunnelPtr==='string'&&tunnelPtr!==brokerPtr&&tunnelHost.split('@')[0]!==brokerHost.split('@')[0]&&
    tunnelHost.split('@')[1].toLowerCase()===brokerHost.split('@')[1].toLowerCase());
  function snapshot(){
    const broker=probe(brokerPtr,brokerHost),tunnel=split?probe(tunnelPtr,tunnelHost):broker;
    if(split)check(broker.pid!==tunnel.pid&&broker.socket!==tunnel.socket);
    ports(tunnel.pid);return {broker,tunnel};
  }
  const initial=snapshot();
  return {broker:initial.broker,ensure(){
    const next=snapshot();
    for(const k of ['broker','tunnel'])check(initial[k].pid===next[k].pid&&initial[k].socket===next[k].socket&&initial[k].stamp===next[k].stamp);
  }};
}
function localScope(e){
  check(e.PORTAL_QA_SCOPE==='isolated-staging'&&e.PORTAL_QA_PROJECT===project);
  const rev=e.PORTAL_STAGE_REVISION,cp=e.PORTAL_STAGE_CHECKPOINT;
  check(/^[a-f0-9]{40}$/.test(rev)&&!rev.startsWith('7db4d11')&&!rev.startsWith('f0e9eced')&&/^checkpoint\.[A-Za-z0-9]{8}$/.test(cp));
  check(e.PORTAL_BASE===app&&e.PORTAL_MAIL?.replace(/\/$/,'')===mail&&!e.DEBUG&&!e.PWDEBUG);
  privateFile(e.PORTAL_ENV_FILE);check(isAbsolute(e.PORTAL_CHROME)&&lstatSync(e.PORTAL_CHROME).isFile());accessSync(e.PORTAL_CHROME,constants.X_OK);
  const names=[relative,relative.replace(/\.py$/,'.mjs'),'scripts/portal-qa/manufacturer-request/run.mjs','scripts/portal-qa/manufacturer-request/profile.mjs','scripts/portal-qa/browser.mjs','scripts/portal-qa/qa-target.mjs','scripts/portal-qa/owned-activation.mjs'];
  check(command('/usr/bin/git',['-C',repo,'rev-parse','HEAD'])[0].trim()===rev);
  check(!command('/usr/bin/git',['-C',repo,'status','--porcelain','--','scripts/portal-qa'])[0].trim());
  check(command('/usr/bin/git',['-C',repo,'ls-files','--',...names])[0].trim().split('\n').length===names.length);
  const transport=bindStageTransports(e);
  return {rev,cp,transport};

}
function own(x){
  const id=x.email?.match(/^qa-manufacturer-([a-f0-9-]{36})@cabinet-qa\.local$/)?.[1];
  check(runUuid.test(id)&&x.company==='Portal QA SYNTHETIC Manufacturer '+id&&(!x.runId||x.runId===id)&&/^9999999\d{5}$/.test(x.bin));
  return {run:id,bin:x.bin};
}
let pendingScope;
export function attestStage(){return pendingScope??=openStage();}
async function openStage(){
  const {rev,cp,transport}=localScope(process.env);
  const {opts,host}=transport.broker;
  const mode=process.env.PORTAL_WRITE_CASE==='manufacturer-request'?'manufacturer':process.env.PORTAL_WRITE_CASE==='observer-invitation'?'observer':'browser';
  const [jwks,instanceBytes,listing]=await Promise.all([readLoopback(app+'/kc/realms/imbc/protocol/openid-connect/certs'),readLoopback(receiptUrl),
    readLoopback(mail+'/api/v1/search?query=to%3Aoperator%40operator.local&start=0&limit=1')]);
  const instance=JSON.parse(instanceBytes).instance;check(typeof instance==='string'&&/^[a-f0-9]{64}$/.test(instance));
  const last=JSON.parse(listing).messages?.[0];
  check(JSON.parse(jwks).keys?.length&&typeof last?.ID==='string'&&last.To?.some(x=>x.Address.toLowerCase()==='operator@operator.local'));
  const child=spawn('/usr/bin/ssh',[...opts,host,'sudo','-n','--','/usr/local/libexec/imbc-qa-attest'],{stdio:['pipe','pipe','ignore']});
  child.stdin.on('error',()=>{});const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let closed=false,closing=false,live=true,ident,subjectChecked=false,closePromise;const controller=new AbortController();
  const terminate=()=>{child.stdin.end();if(child.exitCode===null)child.kill();};
  const exited=new Promise(resolve=>{const ended=()=>{live=false;if(!closing&&!closed)controller.abort(new Error('Staging attestation lost'));resolve();};child.once('exit',ended);child.once('error',ended);});
  const whileLive=()=>{if(!closed)terminate();};process.once('exit',whileLive);
  async function exchange(data,timeout=35000){
    check(!closed&&live);let timer;
    try{
      child.stdin.write(JSON.stringify(data)+'\n');
      const r=await Promise.race([lines.next(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Staging scope timed out')),timeout);})]);
      check(!r.done&&r.value.length<500);const result=JSON.parse(r.value);check(result?.refused!==true);return result;
    }catch{terminate();throw Error('Staging scope refused the named check');}
    finally{clearTimeout(timer);}
  }
  let unknownOutcome, graceTimer;
  const fail=()=>{controller.abort();terminate();};
  const onUnknown=reason=>{
    if(unknownOutcome)return;unknownOutcome=reason;
    process.exitCode=1;process.stderr.write('qa_request_outcome_unknown: scenario stopped without retry\n');
    controller.abort(reason);
    // NFR-11: keep the broker input open without sending done/close. It owns the 7-second deadline.
    graceTimer=setTimeout(terminate,7500);
    void exited.then(()=>clearTimeout(graceTimer));
  };
  const supervisor=createStageRequestSupervisor({instance,signal:controller.signal,exchange,fail,onUnknown,beforeClose:()=>{closing=true;},ensureCurrent:async()=>{
    check(live&&!closing&&!closed&&!controller.signal.aborted);
    transport.ensure();
    const [keyBytes,stamp]=await Promise.all([readLoopback(app+'/kc/realms/imbc/protocol/openid-connect/certs'),readLoopback(receiptUrl)]);
    check(sha(keyBytes)===sha(jwks)&&JSON.parse(stamp).instance===instance);
    check((await exchange({op:'verify',instance})).ok===true&&live&&!closing&&!closed);
    transport.ensure();
  }});
  const {ask}=supervisor;
  let imbcMailbox;
  try{child.stdin.write(JSON.stringify({revision:rev,checkpoint:cp})+'\n');
  const ready=await ask({op:'hello',case:mode,web:sha(jwks),mail:sha(last.ID),instance});check(ready.ready===true&&typeof ready.imbcMailbox==='boolean');
    imbcMailbox=ready.imbcMailbox;}
  catch(err){process.removeListener('exit',whileLive);terminate();throw err;}
  return {revision:rev,signal:controller.signal,imbcMailbox,commodityCode:'qa_synthetic_alpha_v1',
    ensure:supervisor.ensure,request:supervisor.request,withRequest:supervisor.withRequest,
    async checkObserver({account,organization,run,hash}){
      check(mode==='observer'&&uuid.test(account)&&uuid.test(organization)&&runUuid.test(run)&&/^[a-f0-9]{64}$/.test(hash));
      return (await ask({op:'observer',account,organization,run,hash})).ok===true;
    },
    async checkAbsent(x){check(!ident);const target=own(x);const ok=(await ask({op:'absent',...target})).ok===true;if(ok)ident=target;return ok;},
    async checkActionSubject(x){const f=own(x);check(ident&&ident.run===f.run&&ident.bin===f.bin&&uuid.test(x.subject)&&!subjectChecked);
      subjectChecked=(await ask({op:'subject',hash:sha(x.subject)})).ok===true;return subjectChecked;},
    async requestNoticeCounts(x){check(ident&&subjectChecked&&uuid.test(x.requestId)&&x.manufacturerEmail==='qa-manufacturer-'+ident.run+'@cabinet-qa.local'&&
      x.operatorEmail==='operator@operator.local'&&x.outsiderEmail==='manufacturer@demo.local');
      const r=await ask({op:'counts',request:x.requestId});check(r.manufacturerMessages===3&&r.operatorMessages===1&&r.otherManufacturerMessages===0&&r.imbcMailboxMessages===Number(imbcMailbox));return r;},
    close(){return closePromise??=(async()=>{
      let finished=false,exitTimer;
      try {
        if(unknownOutcome)throw unknownOutcome;
        await supervisor.close();
        child.stdin.end();
        await Promise.race([exited,new Promise((_,reject)=>{exitTimer=setTimeout(()=>reject(Error('QA broker did not exit after close')),5000);})]);
        check(child.exitCode===0);finished=true;
      }finally{
        clearTimeout(exitTimer);
        closed=true;process.removeListener('exit',whileLive);
        if(!finished&&!unknownOutcome)terminate();
        await exited;
      }
    })();},
  };
}
