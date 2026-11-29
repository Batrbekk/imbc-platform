import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { publicOrigin, checkPublicRevision } from './session.mjs';
export async function publicEnquiry(ctx) {
  assert(ctx.base===publicOrigin && ctx.writeCases?.has('operator-enquiry'));
  await checkPublicRevision(ctx.revision);
  await ctx.verifyTarget();
  const api='/api/v1/inquiries', marker='QA-OP05-'+randomUUID(), q=marker+' operator question', answer=marker+' SME answer';
  const sessions=[];
  const event=(p,path,method)=>p.waitForResponse(r=>new URL(r.url()).origin===ctx.base && new URL(r.url()).pathname===path && r.request().method()===method);
  let step='login', passed=false, signedOut=0;
  try{
    const op=await ctx.signIn('operator','en');sessions.push(op);const ex=await ctx.signIn('expert','en');sessions.push(ex);
    assert.notEqual(op.context,ex.context);
    const o=op.page,e=ex.page;
    step='open-inboxes';
    for(const [p,path] of [[e,'/imbc/requests'],[o,'/operator/requests']]) {
      const [resp]=await Promise.all([event(p,api,'GET'),p.goto(ctx.base+path)]);assert.equal(resp.status(),200);
    }
    step='operator-sends';
    await o.locator('[data-fa="request-new"][data-fv="imbc"]').click();await o.locator('#final-request-subject').fill(marker);
    await o.locator('#final-request-message').fill(q);await ctx.verifyTarget();
    const [created]=await Promise.all([event(o,api,'POST'),o.locator('#final-request-submit').click()]);assert(created.ok());
    const {thread}=await created.json();assert.match(thread.id,/^[a-f0-9-]{36}$/);assert.equal(thread.subject,marker);
    const row='tr[data-fa="request-detail"][data-fv="'+thread.id+'"]';
    if(new URL(o.url()).searchParams.get('inquiry')!==thread.id)await o.locator(row).click();
    step='expert-reads';await e.locator(row).click({timeout:75000});await e.getByText(q,{exact:true}).waitFor();
    step='expert-replies';await e.locator('textarea[name=reply]').fill(answer);await ctx.verifyTarget();
    const [sent]=await Promise.all([event(e,api+'/'+thread.id+'/messages','POST'),e.locator('#expert-reply-submit').click()]);assert(sent.ok());
    step='operator-sees-reply';await o.getByText(answer,{exact:true}).waitFor({timeout:75000});
    await o.reload();await o.getByText(q,{exact:true}).waitFor();await o.getByText(answer,{exact:true}).waitFor();passed=true;
  }finally{
    for(const s of sessions.reverse()){
      const close=s.page.locator('[role="dialog"] [data-fa="close-panel"]').last();
      try{if(await close.isVisible())await close.click();await ctx.signOut(s);signedOut++;}catch{await s.context.close();}
    }
    assert.equal(signedOut,sessions.length,'Sign-out after '+step);
  }
  return {passed, signedOut,step};
}
