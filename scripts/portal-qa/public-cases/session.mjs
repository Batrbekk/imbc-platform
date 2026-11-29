import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { challengeKind, parseRoster } from '../otp-challenge.mjs';

export const publicOrigin = process.env.PORTAL_PUBLIC_ORIGIN ?? '';
const originPin = 'fdfaf2423dfcdba9e97a4e39c908e981675ef0b7301aca604085170e32ce2ff0';
const homes = { manufacturer: '/manufacturer/overview', expert: '/imbc/overview', administrator: '/admin/overview',
  observer: '/dashboard', operator: '/dashboard', director: '/dashboard' };
const same = (url, path) => { const u = new URL(url); return u.origin === publicOrigin && u.pathname === path; };
export async function checkPublicRevision(sha) {
  assert.equal(createHash('sha256').update(publicOrigin).digest('hex'),originPin,'Unknown public QA origin');
  assert(/^[a-f0-9]{40}$/.test(sha));
  const r = await fetch(publicOrigin+'/api/health/release', { redirect:'error', cache:'no-store', signal:AbortSignal.timeout(15000) });
  assert.equal(r.status,200,'Public deployment has no release receipt');
  assert.equal((await r.json()).revision,sha,'Public release does not match target');
}
// A second independent browser may log in during the same account's one-minute resend window.
export async function resolveIssuedChallenge(first, resend) {
  assert.equal(first.status(), 202);
  const state=await first.json();
  if(state.sent===false && state.reason==='too_soon'){
    assert(Number.isInteger(state.retryAfter)&&state.retryAfter>=1&&state.retryAfter<=60,'Invalid resend delay');
    const next=await resend(state.retryAfter);assert.equal(next.status(),202);
    const challenge=await next.json();
    assert(challenge?.reason!=='too_soon','Server did not issue a fresh challenge after cooldown');
    return challenge;
  }
  return state;
}

export function publicSessions({ chrome, accounts, revision, fixed=false, readMailbox, verifyOperatorReceipt }) {
  const byEmail = parseRoster(accounts), byRole = new Map(accounts.map(a => [a.role,a]));
  assert.equal(new Set(accounts.map(a=>a.password)).size,6,'Expected independent passwords');
  assert(accounts.every(a=>typeof a.password === 'string' && a.password.length >= 24),'Expected strong synthetic passwords');
  const verifyTarget = async () => { await verifyOperatorReceipt(); await checkPublicRevision(revision); };
  const getMe = p => p.evaluate(async()=>{const r=await fetch('/api/auth/me',{cache:'no-store'});return r.ok ? await r.json() : {status:r.status};});
  async function signIn(role,locale,own) {
    await verifyTarget();
    const a = own ?? byRole.get(role);
    if(own) assert(own.role===role && ['manufacturer','observer'].includes(role) &&
      new RegExp('^qa-'+role+'-[a-f0-9-]{36}@(?:auth|cabinet)-qa\\.local$').test(own.email) && /^[\da-f-]{36}$/.test(own.id));
    assert(a && a.role===role && ['en','ru','kk'].includes(locale));
    const nominated = !own && fixed ? byEmail.get(a.email) : undefined;
    const baseline = nominated ? [] : (await readMailbox(a.email)).map(x=>x.id);
    const context=await chrome.newContext({locale,serviceWorkers:'block',viewport:{width:1440,height:900}});
    try{
      await context.route('**/*',r=>new URL(r.request().url()).origin===publicOrigin?r.continue():r.abort());
      await context.addCookies([{name:'NEXT_LOCALE',value:locale,url:publicOrigin}]);
      const page=await context.newPage(); page.setDefaultTimeout(25000);
      const pkce=page.waitForRequest(r=>{const u=new URL(r.url());return u.origin===publicOrigin && u.pathname.endsWith('/protocol/openid-connect/auth') && u.searchParams.get('code_challenge_method')==='S256' && u.searchParams.get('redirect_uri')===publicOrigin+'/api/auth/callback';});
      await page.goto(publicOrigin+'/login?logged_out=1');await page.locator('a[href^="/api/auth/login?"]').click();await pkce;
      const f=page.locator('#kc-form-login');
      await f.locator('input[name=username]').fill(a.email);await f.locator('input[name=password]').fill(a.password);
      const response=path=>page.waitForResponse(r=>same(r.url(),path)&&r.request().method()==='POST');
      const [issued]=await Promise.all([response('/api/auth/otp/send'),f.locator('button[type=submit]').click()]);
      const pending=await getMe(page);assert.equal(pending.user?.id,a.id,'Unexpected pending account');
      const dispatch=await resolveIssuedChallenge(issued,async seconds=>{
        assert(pending.user.email===a.email && pending.user.role===role && pending.gates?.mfa===false);
        const resend=page.locator('button.auth-submit[type=button]');
        await page.waitForFunction(()=>{const button=document.querySelector('button.auth-submit[type=button]');return button && !button.disabled;},undefined,{timeout:(seconds+15)*1000});
        const [again]=await Promise.all([response('/api/auth/otp/send'),resend.click()]);return again;
      });
      const kind=challengeKind({account:nominated,role,email:a.email,session:pending,dispatch});
      const input=page.locator('input[name=code]'), button=page.locator('form:has(input[name=code]) button[type=submit]');
      let code;
      if(kind==='fixed'){
        await input.fill('000001');
        const [denied]=await Promise.all([response('/api/auth/otp/verify'), button.click()]);
        assert.equal(denied.status(),400);assert.equal((await getMe(page)).gates.mfa,false);
        code='000000';
      }else{
        for(let i=0;i<14 && !code;i++){
          const fresh=(await readMailbox(a.email)).filter(m=>!baseline.includes(m.id) && m.otp);
          assert(fresh.length<=1,'Multiple fresh OTPs for this recipient');
          if(fresh.length)code=fresh[0].otp;else await delay(800);
        }
        assert(typeof code==='string' && /^\d{6}$/.test(code),'No fresh addressed OTP');
      }
      await input.fill(code);
      const [ok]=await Promise.all([response('/api/auth/otp/verify'),button.click()]);assert.equal(ok.status(),200);
      const home=homes[role], on=(...paths)=>page.waitForURL(u=>u.origin===publicOrigin&&paths.includes(u.pathname));
      await on(home,'/auth/responsibility','/auth/nda');
      if(new URL(page.url()).pathname==='/auth/responsibility'){
        const copy=JSON.parse(await readFile(new URL('../../../apps/web/messages/'+locale+'.json',import.meta.url),'utf8'));
        await page.getByRole('button',{name:copy.responsibility.accept,exact:true}).click();await on(home,'/auth/nda');
      }
      if(new URL(page.url()).pathname==='/auth/nda'){assert.equal(role,'manufacturer');await page.getByRole('checkbox').click();await page.locator('form button[type=submit]').click();await on(home);}
      await page.locator('#main-content h1').first().waitFor();
      const me=await getMe(page);assert.deepEqual([me.user.id,me.user.role,me.gates.mfa,me.gates.responsibility,me.homePath],[a.id,role,true,true,home]);
      return {page,context,role,home,locale,kind,me};
    }catch(error){await context.close();throw error;}
  }
  async function signOut({page,context}){
    try{await page.locator('#shell-account-btn').click();await page.locator('#account-menu [data-shell-action=logout]').click();
      await page.waitForURL(u=>u.origin===publicOrigin&&u.pathname==='/login'&&u.searchParams.get('logged_out')==='1');
      assert.equal((await getMe(page)).status,401);
    }finally{await context.close();}
  }
  return {base:publicOrigin,signIn,signOut,verifyTarget};
}
