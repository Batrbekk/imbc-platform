// Synthetic local acceptance: two actual signed-in browser sessions and PostgreSQL through the BFF.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {base,browser,signIn,signOut,assertQaWrite} from './browser.mjs';
const sessions=[],proof={published:false,visibleWithoutReload:false,withdrawnWithoutReload:false,signedOut:0};
const name='QA-HELP-'+randomUUID(), langs=['en','ru','kk'];
const result=(p,tail,method)=>p.waitForResponse(r=>new URL(r.url()).origin===base&&new URL(r.url()).pathname.startsWith('/api/v1/'+tail)&&r.request().method()===method,{timeout:45000});
let step='scope';
try{
 assert.equal(process.env.PORTAL_QA_SCOPE,'local');assert.equal(process.env.PORTAL_WRITE_CASE,'synthetic-help');await assertQaWrite();
 step='sign-in';const admin=await signIn('administrator','en');sessions.push(admin);const operator=await signIn('operator','en');sessions.push(operator);
 const a=admin.page,o=operator.page;
 step='open-help';await Promise.all([a.goto(base+'/admin/content/help'),o.goto(base+'/help')]);
 await a.locator('[data-editorial="help"]').waitFor();await o.locator('[data-role-help="operator"] #help-faq-list').waitFor();
 let docs=0;o.on('request',r=>{if(r.isNavigationRequest()&&r.frame()===o.mainFrame())docs++});
 step='edit';await a.getByRole('button',{name:'Add article',exact:true}).click();const d=a.getByRole('dialog');
 for(const l of langs){await d.getByRole('tab',{name:l.toUpperCase(),exact:true}).click();await d.locator('#ed-title-'+l).fill(name+' '+l);await d.locator('#ed-body-'+l).fill('Synthetic QA '+l)}
 await d.getByRole('checkbox',{name:'Operator',exact:true}).check();await d.locator('#ed-help-state').selectOption('published');
 step='publish';const [created]=await Promise.all([result(a,'admin/help/articles/','PUT'),d.getByRole('button',{name:'Save',exact:true}).click()]);
 assert.equal(created.status(),200);const {id,version}=await created.json();assert.match(id,/^[a-f0-9-]{36}$/);assert.equal(version,1);proof.published=true;
 step='reader-poll';await o.bringToFront();const faq=o.locator('#help-question-'+id);await faq.waitFor({timeout:68000});assert((await faq.innerText()).includes(name+' en'));assert.equal(docs,0);proof.visibleWithoutReload=true;
 step='withdraw';await a.bringToFront();await a.getByRole('searchbox').fill(name);await a.locator('[data-fa="ed-article-menu"][data-fv="'+id+'"]').click();await a.locator('[data-fa="ed-article-delete"]').click();const [del]=await Promise.all([result(a,'admin/help/articles/'+id,'DELETE'),a.getByRole('dialog').getByRole('button',{name:'Delete',exact:true}).click()]);assert.equal(del.status(),200);
 await o.bringToFront();await faq.waitFor({state:'detached',timeout:68000});assert.equal(docs,0);proof.withdrawnWithoutReload=true;
}catch(e){process.exitCode=1;process.stderr.write('Help check failed at '+step+': '+(e?.name??'error')+'\n')}
finally{for(const s of sessions.reverse()){try{await s.page.keyboard.press('Escape');await signOut(s);proof.signedOut++}catch{process.exitCode=1}}await browser.close();process.stdout.write(JSON.stringify(proof)+'\n')}
