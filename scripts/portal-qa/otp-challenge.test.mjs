import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { parseRoster, challengeKind } from './otp-challenge.mjs';
const rows = ['administrator','director','expert','manufacturer','observer','operator']
  .map(role => ({ id: randomUUID(), role, email:role+'@sample.local' }));
const account = parseRoster(rows).get(rows[1].email);
const session = {user:{...account},gates:{mfa:false},otpDelivery:'development_code'};
const dispatch = {sent:false,reason:'development_code'};
const context = {account, role:account.role, email:account.email, session, dispatch};
test('only the nominated pending ID, role and address can take the fixed branch', () => {
  assert.equal(challengeKind(context), 'fixed');
  for(const altered of [
    {...context, account:undefined}, {...context, session:{...session,gates:{mfa:true}}},
    {...context, session:{...session,user:{...account,id:randomUUID()}}},
    {...context, session:{...session,user:{...account,role:'expert'}}},
    {...context, session:{...session,user:{...account,email:'wrong@test.local'}}},
    {...context, dispatch:{sent:false,reason:'too_soon'}},
    {...context, dispatch:{sent:true}}, {...context, session:{...session,otpDelivery:'email'}},
  ]) assert.throws(()=>challengeKind(altered));
});
test('the email branch requires an actual dispatch and the expected identity', () => {
  const normal = {...context,account:undefined,session:{...session,otpDelivery:'email'}, dispatch:{sent:true}};
  assert.equal(challengeKind(normal),'mail');
  for(const dispatch of [{sent:false},{sent:false,reason:'development_code'},{sent:'true'}])
    assert.throws(()=>challengeKind({...normal,dispatch}));
});
test('no wildcard, real addresses, duplicated accounts or incomplete roster', () => {
  for (const r of [rows.slice(1), [...rows.slice(1),rows[1]], rows.map((v,i)=>i?v:{...v,id:'*'}),
    rows.map((v,i)=>i?v:{...v,email:'real@example.org'}),rows.map((v,i)=>i?v:{...v,id:rows[1].id})]) {
    assert.throws(()=>parseRoster(r));
  }
});
