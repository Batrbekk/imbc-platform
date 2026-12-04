import type {AdminOrganization,PullAdminCredential} from '@imbc/contracts';
import {Link} from 'react-router';
import {useTranslations} from 'use-intl';
import {Button,buttonClass} from '@/portal/ui/button';
import {Badge} from '@/portal/ui/badge';
import {Choice} from '@/portal/ui/choice';
import {CopyValue} from '@/portal/ui/copy-value';
import {DataTable} from '@/portal/ui/data-table';
import {EmptyState} from '@/portal/ui/empty-state';
import {ErrorState} from '@/portal/ui/error-state';
import {Field} from '@/portal/ui/field';
import {Icon} from '@/portal/ui/icon';
import {MobileCardList,MobileRowCard} from '@/portal/ui/mobile-cards';
import {RowMenu} from '@/portal/ui/row-menu';
import {toast} from '@/portal/ui/toast-store';
import {usePortalFormat} from '@/portal/ui/use-portal-format';
type Row=PullAdminCredential&{purpose?:string|null};
const active=(r:Row)=>r.revokedAt===null&&(r.expiresAt===null||new Date(r.expiresAt).getTime()>Date.now());
export function PortalKeyRegister({operators,orgId,rows,choose,mobile,busy,error,retry,ambiguous,notice,blocked,onIssue,onRevoke}:{
 operators:readonly Pick<AdminOrganization,'id'|'name'|'type'>[];orgId:string|null;rows:readonly Row[]|null;choose:(v:string)=>void;mobile:boolean;busy:boolean;error:boolean;retry:()=>void;ambiguous:boolean;notice?:string;blocked:boolean;onIssue:()=>void;onRevoke:(r:Row)=>void;
}){
 const t=useTranslations('adminSystem'),p=useTranslations('adminPull'),roles=useTranslations('roles'),common=useTranslations('common'),f=usePortalFormat();const count=rows?.filter(active).length;
 const state=(r:Row)=><Badge key="status" tone={active(r)?'success':'neutral'} label={r.revokedAt?t('keyRevoked'):active(r)?t('keyActive'):p('expired')}/>;
 // P2-16 (wave 2): пустые состояния раздела — единый паттерн `ui.empty` прототипа: значок раздела, заголовок, описание, действие.
 return <><header className="access-subhead"><div><h2 className="section-title">{t('api')}</h2><p className="section-subtitle">{t('apiIntro')}</p></div><div className="admin-toolbar">{!mobile&&orgId&&<Button primary icon="plus" label={t('issue')} disabled={busy||blocked||!rows||error} onClick={onIssue}/>}</div></header>
 {error?<ErrorState onRetry={retry}/>:!orgId?<div className="imbc-card"><EmptyState icon="buildings" title={t('noOperators')} subtitle={t('addOperatorHint')} action={<Link className={buttonClass({small:true})} to="/admin/accounts?tab=organizations">{t('organizations')}</Link>}/></div>:<>
 <div className="imbc-card admin-section api-organization"><Field id="api-operator" label={roles('operator')}><Choice id="api-operator" value={orgId} options={operators.map(o=>({value:o.id,label:o.name}))} onChange={choose} ariaLabel={roles('operator')} searchLabel={roles('operator')}/></Field>
 <div className="api-access-summary"><div><span>{t('access')}</span><Badge tone={count?'success':'neutral'} label={count===undefined?'—':t(count?'accessIssued':'accessNotIssued')}/></div><strong className="tabular-nums">{count!==undefined?t('activeKeys',{n:count}):'—'}</strong></div></div>
 <aside className="api-callout"><Icon name="info"/><div><strong>{t('secretTitle')}</strong><p>{t('secretHint')}</p></div></aside>
 {ambiguous&&<p role="alert">{p('ambiguous')}</p>}{notice&&<p role="status">{notice}</p>}
 <section className="access-key-list"><h2 className="section-title">{t('keys')}</h2>{!rows?<p role="status">{common('loading')}</p>:!rows.length?<div className="imbc-card"><EmptyState icon="key" title={t('noKeys')} subtitle={mobile?'':t('firstKey')} action={!mobile?<Button primary small icon="plus" label={t('issue')} disabled={busy||blocked||error} onClick={onIssue}/>:undefined}/></div>:mobile?<MobileCardList>{rows.map(r=><MobileRowCard key={r.id} title={r.keyPrefix} badges={[state(r)]} fields={[{label:t('purpose'),value:r.purpose??'—'},{label:t('issuedOn'),value:f.date(r.issuedAt)}]}/>)}</MobileCardList>:<DataTable rows={[...rows]} rowKey={r=>r.id} empty={null} columnWidths={[23,25,15,13,13,11]} columns={[
 {id:'identifier',header:t('identifier'),cell:r=><div className="api-key-id"><CopyValue value={r.keyPrefix} copyLabel={t('copyId')}/></div>},{id:'purpose',header:t('purpose'),cell:r=>r.purpose??'—'},
 {id:'state',header:t('state'),cell:state},{id:'issued',header:t('issuedOn'),cell:r=>f.date(r.issuedAt)},{id:'revoked',header:t('revokedOn'),cell:r=>r.revokedAt?f.date(r.revokedAt):'—'}
 ]} rowActions={r=><RowMenu name={r.keyPrefix} items={[{id:'copy',label:t('copyId'),icon:'copy',onSelect:()=>void navigator.clipboard?.writeText(r.keyPrefix).then(()=>toast(t('copied'),{type:'success'}),()=>undefined)},...(active(r)?[{id:'admin-key-revoke',label:t('revoke'),icon:'power',danger:true,onSelect:()=>onRevoke(r)}]:[])]}/>}/>}</section></>}</>;
}
