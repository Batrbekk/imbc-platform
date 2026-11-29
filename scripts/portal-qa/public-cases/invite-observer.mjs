import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { checkPublicRevision, publicOrigin } from './session.mjs';

export async function publicObserverInvitation(ctx) {
  assert(ctx.base===publicOrigin && ctx.writeCases?.has('observer-invitation'));
  await checkPublicRevision(ctx.revision);await ctx.verifyTarget();
  const run=randomUUID(), email='qa-observer-'+run+'@auth-qa.local', fullName='Portal QA SYNTHETIC Observer '+run;
  const password='Qa!'+randomBytes(30).toString('base64url'), root='/api/v1/admin/accounts';
  const a=await ctx.signIn('administrator','en'); let id,obs,activation,blocked=false,pendingWrite=false;
  const page=a.page, dict=ctx.dictionary('en'), t=dict.adminAccounts;
  const get=async (p,path)=>p.evaluate(async path=>{const r=await fetch(path,{cache:'no-store'});return {status:r.status,body:r.ok?await r.json():null};},path);
  const event=(p,path,method)=>p.waitForResponse(r=>new URL(r.url()).origin===ctx.base&&new URL(r.url()).pathname===path&&r.request().method()===method);
  const owned=async()=>{
    const r=await get(page,root);assert.equal(r.status,200);
    return r.body.organizations.flatMap(o=>o.accounts.map(ac=>({...ac,org:o.id}))).filter(x=>x.email===email&&x.role==='observer');
  };
  try{
    const listed=await get(page,root);assert.equal(listed.status,200);
    const orgs=listed.body.organizations.filter(o=>o.type==='observer' && o.accounts.some(u=>u.id===ctx.accountIds.observer && u.role==='observer'));assert.equal(orgs.length,1);const org=orgs[0];
    assert.equal((await owned()).length,0);assert.equal((await ctx.readMailbox(email)).length,0);
    await page.goto(ctx.base+'/admin/accounts');await page.getByRole('button',{name:t.inviteUser,exact:true}).first().click();
    const form=page.getByRole('dialog');await form.getByRole('textbox',{name:t.email,exact:true}).fill(email);
    await form.getByRole('textbox',{name:t.name,exact:true}).fill(fullName);
    await form.getByRole('button',{name:t.role,exact:true}).click();await page.getByRole('option',{name:dict.roles.observer,exact:true}).click();
    await form.getByRole('button',{name:t.organization,exact:true}).click();await page.getByRole('option',{name:org.name,exact:true}).click();
    await ctx.verifyTarget();pendingWrite=true;
    const [invite]=await Promise.all([event(page,root,'POST'),form.getByRole('button',{name:t.invite,exact:true}).click()]);
    assert.equal(invite.status(),201);const account=(await invite.json()).account;
    assert(account.email===email && account.role==='observer' && account.state==='invited' && /^[a-f0-9-]{36}$/.test(account.id));id=account.id;
    let action;
    for(let i=0;i<20&&!action;i++){const matches=(await ctx.readMailbox(email)).filter(m=>m.action);assert(matches.length<=1);action=matches[0]?.action;if(!action)await delay(800);}
    const u=new URL(action),issuer=ctx.base+'/kc/realms/imbc';assert(u.origin===ctx.base && u.pathname==='/kc/realms/imbc/login-actions/action-token' && !u.username && !u.password && !u.hash);
    const token=u.searchParams.get('key');assert(token && u.searchParams.getAll('key').length===1);
    const claims=JSON.parse(Buffer.from(token.split('.')[1],'base64url'));
    assert(claims.iss===issuer && claims.aud===issuer && /^[a-f0-9-]{36}$/.test(claims.sub) && claims.exp>Date.now()/1000);
    // Independently resolve the fresh synthetic IdP subject from the protected, attested deployment.
    assert.equal(await ctx.invitedSubject({email,id,organizationId:org.id}),claims.sub);
    activation=await ctx.newOwnedContext();const act=await activation.newPage();await act.goto(u.href);
    const pf=act.locator('#kc-passwd-update-form'),next=act.locator('a.auth-submit[href*="login-actions/"]');await pf.or(next).first().waitFor();
    if(!await pf.isVisible())await next.first().click();await pf.locator('[name=password-new]').fill(password);await pf.locator('[name=password-confirm]').fill(password);
    const [updated]=await Promise.all([event(act,'/kc/realms/imbc/login-actions/required-action','POST'),pf.locator('button[type=submit]').click()]);assert([200,302,303].includes(updated.status()));
    await activation.close();activation=null;
    obs=await ctx.signIn('observer','en',{email,id,password,role:'observer'});
    const [catalog]=await Promise.all([event(obs.page,'/api/v1/catalog/search','GET'),obs.page.goto(ctx.base+'/catalog')]);assert.equal(catalog.status(),200);
    await obs.page.locator('#main-content h1').first().waitFor();assert.equal((await get(obs.page,root)).status,403);
    await page.goto(ctx.base+'/admin/accounts');
    await page.getByRole('searchbox',{name:dict.adminUsers.search,exact:true}).fill(email);
    const row=page.getByRole('row').filter({has:page.locator('[data-account="'+email+'"]')});await row.getByRole('button',{name:t.actions.replace('{email}',email),exact:true}).click();
    await page.getByRole('menuitem',{name:t.block,exact:true}).click();await ctx.verifyTarget();
    const [br]=await Promise.all([event(page,root+'/'+id+'/block','POST'),page.getByRole('alertdialog').getByRole('button',{name:t.block,exact:true}).click()]);
    assert.equal(br.status(),200);assert.equal((await br.json()).account.state,'blocked');blocked=true;
    for(const path of ['/api/auth/me','/api/v1/catalog/search'])assert.equal((await get(obs.page,path)).status,401);
    await obs.page.reload();await obs.page.waitForURL(u=>u.origin===ctx.base && u.pathname==='/login');
    return {passed:true,invited:true,entered:true,catalog:true,blocked:true,revoked:true};
  }finally{
    try{
      if(pendingWrite&&!blocked){
        const candidates=await owned();assert(candidates.length<=1);
        if(candidates.length && candidates[0].state!=='blocked'){
          assert(!id||id===candidates[0].id);await ctx.verifyTarget();
          const dst=root+'/'+candidates[0].id+'/block';const b=await page.request.post(ctx.base+dst,{maxRedirects:0,headers:{origin:ctx.base}});
          assert.equal(b.status(),200);assert.equal((await b.json()).account.state,'blocked');
        }
      }
    }finally{await obs?.context.close();await activation?.close();await ctx.signOut(a);}
  }
}
