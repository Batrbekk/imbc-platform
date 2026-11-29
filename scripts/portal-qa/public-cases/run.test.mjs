import assert from 'node:assert/strict';
import test from 'node:test';
import { producerResult, result } from './run.mjs';
import { publicSessions } from './session.mjs';
import {randomUUID} from 'node:crypto';
test('a counter before validation or in a fourth organization never satisfies N of 3',()=>{
 const proof={operatorRegistered:true,pendingCount:0,expertValidated:true,confirmedCount:1,denominator:3};
 assert(producerResult('confirmed-cooperation',proof));
 for(const x of [{pendingCount:1},{confirmedCount:0},{denominator:4},{expertValidated:false}])
   assert.equal(producerResult('confirmed-cooperation',{...proof,...x}),false);
});
test('a completed receipt is required independently per flow; an untested result is never passed or failed',()=>{
 assert.equal(producerResult('manufacturer-profile-review',{passed:true}),false);
 assert.equal(producerResult('manufacturer-survey',{manufacturerSubmittedSelectedSite:true}),false);
 assert.equal(producerResult('anonymous-manufacturer-inquiry',{created:true,manufacturerReplied:true}),false);
 assert.equal(result('public',null,'нет фикстуры').status,'не проверен');
 assert.equal(result('public',false,'неверное состояние').status,'упал');
});
test('a global reused password or an incomplete roster cannot start a browser',()=>{
 const accounts=['expert','manufacturer','operator','observer','administrator','director']
     .map(role=>({id:randomUUID(),role,email:role+'@example.local',password:'x'.repeat(32)}));
 assert.throws(()=>publicSessions({accounts}));
 assert.throws(()=>publicSessions({accounts:accounts.slice(1)}));
});
