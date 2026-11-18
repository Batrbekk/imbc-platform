import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync,mkdtempSync,writeFileSync,mkdirSync,rmSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KeycloakAdminService } from '../../src/modules/auth/keycloak-admin.service.js';
import type { Env } from '../../src/config/env.js';
import { nativeContext,assertNativeMailpit } from './native-cohort.js';
const docker=(args:string[])=>execFileSync('docker',args,{encoding:'utf8',timeout:15000}).trim();
export async function startMigrationIdp() {
  const native=nativeContext();
  const smtp=new URL(assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_SMTP_URL,'smtp'));
  const dir=mkdtempSync(join(tmpdir(),'imbc-migration-idp-')),nonce=randomBytes(32).toString('hex'),label='imbc-migration-idp-'+nonce.slice(0,16);
  mkdirSync(join(dir,'private'),{mode:0o700});
  const adminPassword=randomBytes(32).toString('hex'),clientSecret=randomBytes(32).toString('hex');
  writeFileSync(join(dir,'private','keycloak.env'),`KC_BOOTSTRAP_ADMIN_USERNAME=local_owner\nKC_BOOTSTRAP_ADMIN_PASSWORD=${adminPassword}\n`,{mode:0o600});
  const image=docker(['image','inspect','imbc/keycloak:invites-stage8-v2-20261118-01','--format','{{.Id}}']);
  let id:string|undefined;let base:string|undefined;let token:string|undefined;
  const receipts:{version:number;nonce:string;containerId?:string;imageId:string;parentCohort:string;externalUsers:0;externalMail:0;cleanup?:unknown}={version:1,nonce,imageId:image,parentCohort:native.containerId,externalUsers:0,externalMail:0};
  const close=async()=>{
    if(id){
      const inspect=JSON.parse(docker(['inspect',id]))[0];
      if(inspect.Id!==id||inspect.Config.Labels['imbc.native.owner']!==native.label||inspect.Image!==image)throw new Error('IdP cleanup ownership mismatch');
      // Keep diagnostic types and template/transport failure details, never action-token URLs or credentials.
      const output=docker(['logs',id]).replaceAll(adminPassword,'[secret]').replaceAll(clientSecret,'[secret]').replaceAll(token??'\u0000','[secret]')
        .replace(/https?:\/\/[^\s"'<>]*action-token[^\s"'<>]*/g,'[private action link]')
        .replace(/\b(?:Bearer|access_token=)\s*[^\s,;]+/gi,'[private token]');
      writeFileSync(join(native.artifactsRoot,'local-keycloak.log'),output);
      docker(['rm','-f',id]);let absent=false;try{docker(['inspect',id]);}catch{absent=true;}if(!absent)throw new Error('IdP cleanup absence unproven');receipts.cleanup={absent:true};
    }
    writeFileSync(join(native.artifactsRoot,'local-keycloak-resources.json'),JSON.stringify(receipts,null,2));rmSync(dir,{recursive:true,force:true});
  };
  try {
    id=docker(['create','--name',label,'--label','imbc.native.owner='+native.label,'--env-file',join(dir,'private','keycloak.env'),'-p','127.0.0.1::8080',image,'start-dev','--http-enabled=true','--hostname-strict=false','--spi-theme-static-max-age=-1','--spi-theme-cache-themes=false','--spi-theme-cache-templates=false']);
    appendFileSync(join(native.artifactsRoot,'owned-process-containers.jsonl'),JSON.stringify({id})+'\n',{mode:0o600});
    receipts.containerId=id;writeFileSync(join(native.artifactsRoot,'local-keycloak-resources.json'),JSON.stringify(receipts,null,2));docker(['start',id]);
    const inspect=JSON.parse(docker(['inspect',id]))[0],bindings=inspect.NetworkSettings.Ports['8080/tcp'];
    if(bindings.length!==1||bindings[0].HostIp!=='127.0.0.1'||inspect.Image!==image)throw new Error('Owned IdP loopback mismatch');
    base='http://127.0.0.1:'+bindings[0].HostPort;
    const deadline=Date.now()+90000;
    while(Date.now()<deadline){try{const r=await fetch(base+'/realms/master/protocol/openid-connect/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'password',client_id:'admin-cli',username:'local_owner',password:adminPassword}),signal:AbortSignal.timeout(3000)});if(r.ok){token=(await r.json() as {access_token:string}).access_token;break;}}catch{}await new Promise(r=>setTimeout(r,500));}
    if(!token)throw new Error('Owned IdP startup timed out');
    const admin=async(path:string,init:RequestInit={})=>fetch(base+'/admin/realms'+path,{...init,headers:{authorization:'Bearer '+token,'content-type':'application/json',...init.headers},signal:AbortSignal.timeout(10000)});
    let r=await admin('',{method:'POST',body:JSON.stringify({realm:'migration-local',enabled:true,displayName:'IMBC Platform',loginTheme:'imbc',emailTheme:'imbc',internationalizationEnabled:true,supportedLocales:['kk','ru','en'],defaultLocale:'kk',smtpServer:{host:'host.docker.internal',port:smtp.port,from:'sender@migration.local',fromDisplayName:'IMBC Platform',ssl:'false',starttls:'false',auth:'false'},registrationAllowed:false,verifyEmail:true,actionTokenGeneratedByAdminLifespan:259200})});
    if(!r.ok)throw new Error('Owned realm creation failed '+r.status);
    r=await admin('/migration-local/clients',{method:'POST',body:JSON.stringify({clientId:'imbc-bff',enabled:true,publicClient:false,secret:clientSecret,serviceAccountsEnabled:true,standardFlowEnabled:true,redirectUris:['http://imbc.local/api/auth/login'],attributes:{'pkce.code.challenge.method':'S256'}})});if(!r.ok)throw new Error('Owned client creation failed '+r.status);
    const client=(await(await admin('/migration-local/clients?clientId=imbc-bff')).json() as {id:string}[])[0]!;
    const account=await(await admin('/migration-local/clients/'+client.id+'/service-account-user')).json() as {id:string};
    const realmClient=(await(await admin('/migration-local/clients?clientId=realm-management')).json() as {id:string}[])[0]!;
    const roles=await(await admin('/migration-local/clients/'+realmClient.id+'/roles')).json() as {id:string;name:string}[];
    r=await admin('/migration-local/users/'+account.id+'/role-mappings/clients/'+realmClient.id,{method:'POST',body:JSON.stringify(roles.filter(r=>['manage-users','view-users','query-users'].includes(r.name)))});if(!r.ok)throw new Error('Owned service permissions failed '+r.status);
    const realmSource=JSON.parse(readFileSync(new URL('../../../../infrastructure/keycloak/imbc-realm.json',import.meta.url),'utf8'));const profile=JSON.parse(realmSource.components['org.keycloak.userprofile.UserProfileProvider'][0].config['kc.user.profile.config'][0]);
    r=await admin('/migration-local/users/profile',{method:'PUT',body:JSON.stringify(profile)});if(!r.ok)throw new Error('Owned user profile attributes failed '+r.status);
    const env={PUBLIC_URL:'http://imbc.local',OIDC_ISSUER:base+'/realms/migration-local',OIDC_INTERNAL_URL:base,KEYCLOAK_REALM:'migration-local',KEYCLOAK_ADMIN_CLIENT_ID:'imbc-bff',KEYCLOAK_ADMIN_CLIENT_SECRET:clientSecret,OIDC_CLIENT_ID:'imbc-bff'} as Env;
    return {keycloak:new KeycloakAdminService(env),env,base,admin,close};
  }catch(error){await close();throw error;}
}
