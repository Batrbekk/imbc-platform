import {PortalPageTitle} from '@/portal/ui/page-title';
import {adminOperationsOverviewSchema,can,catalogDownloadContext} from '@imbc/contracts';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Link} from 'react-router';
import {useTranslations} from 'use-intl';
import {PageTitle} from '@/components/app/page-title';
import {readCatalog,useCatalogSessionInvalidated} from '@/features/catalog-downloads/session-proof';
import {useFormat} from '@/i18n/format';
import {meKey,useMe} from '@/lib/session';
import {WORKFLOW_REFRESH_MS,useLiveRefresh} from '@/lib/live-refresh';
import {Badge} from '@/portal/ui/badge';
import {Icon} from '@/portal/ui/icon';
import {ErrorState} from '@/portal/ui/error-state';
import {buttonClass} from '@/portal/ui/button';
import type {ReactNode} from 'react';
import {OverviewWorkspace} from '@/features/operator-overview/operator-overview';
function Metric({title,value,icon,caption,to,text}:{title:string;value:string;icon:string;caption?:string;to?:string;text?:boolean}){
 const inner=<><div className="admin-kpi-label"><h2>{title}</h2><span aria-hidden="true"><Icon name={icon}/></span></div><div className="kpi-value" data-kpi-text={text?'':undefined}>{value}</div>{caption&&<div className="admin-kpi-caption">{caption}</div>}</>;
 return to?<Link className="kpi-card admin-kpi" to={to}>{inner}</Link>:<article className="kpi-card admin-kpi">{inner}</article>;
}
function CardTitle({children,action}:{children:ReactNode;action?:ReactNode}){
 return <header className="admin-card-title"><h2 className="section-title">{children}</h2>{action}</header>;
}
export function AdminOverview(){
 const me=useMe({revalidateSensitiveView:true}),client=useQueryClient(),invalid=useCatalogSessionInvalidated(client);
 const a=me.data,result=useTranslations('directorAudit'),t=useTranslations('adminPortal'),common=useTranslations('common'),f=useFormat();
 const allowed=!!a&&me.isSuccess&&!invalid&&a.user.role==='administrator'&&a.user.organizationType==='imbc'&&a.gates.mfa&&a.gates.responsibility&&!a.gates.initialNdaRequired&&!!can(a.user.role,'accounts.manage');
 const authority={identity:a?catalogDownloadContext(a.user):'',proof:client.getQueryState(meKey)?.dataUpdateCount??0};
 const q=useQuery({queryKey:['catalog',authority.identity,authority.proof,'admin-operations-overview'],enabled:!!allowed,gcTime:0,
 queryFn:async({signal})=>adminOperationsOverviewSchema.parse(await readCatalog(client,authority,'/v1/admin/portal/overview',signal))});
 useLiveRefresh(!!allowed,WORKFLOW_REFRESH_MS,async()=>{await q.refetch({cancelRefetch:false,throwOnError:true});});
 const d=q.isSuccess&&allowed?q.data:undefined;
 // Delta v1.4 (owner decision 30.11.2026): under the administrative block the overview shows the published
 // manufacturer analytics of the design (`SharedViews.renderOverview` with `overviewLead`).
 // Wait for the revalidated session: its proof keys the catalogue reads, so an earlier start would read twice.
 const analytics=!!a&&allowed&&me.fetchStatus==='idle'&&!!can(a.user.role,'dashboard.read');
 if(!d){const state=q.isError||me.isError||me.isSuccess&&!allowed?<ErrorState onRetry={()=>void q.refetch()}/>:<p role="status">{common('loading')}</p>;
  return analytics?<OverviewWorkspace authority={authority} role="administrator" lead={<><PortalPageTitle title={t('overview')} subtitle={t('overviewSub')}/>{state}</>}/>:<><PageTitle title={t('overview')}/>{state}</>;}
 // A-35 (ADM-01): each source keeps its own status and date; the summary tells a partial success from no data at all.
 const states=d.integrations.map(v=>v.state);
 const status=states.includes('unavailable')?'unavailable':states.length&&states.every(v=>v==='accepted')?'accepted':states.includes('accepted')?'partial':states.includes('working')?'working':'unobserved';
 const provider=(name:string)=>name==='adata'?'Adata':'e-Ondiris';
 const sources=d.integrations.map(r=>provider(r.provider)+': '+(r.observedAt?f.dateTime(r.observedAt):t('noDate'))).join(' · ');
 const from=new Date(Date.parse(d.asOf)-86400000).toISOString(),auditQuery=new URLSearchParams({from,to:d.asOf});
 const lead=<>
 <PortalPageTitle title={t('overview')} subtitle={t('overviewSub')}/>
 <div className="admin-kpis" data-account-count={d.metrics.activeUsers} data-organization-count={d.metrics.organizations} data-events-count={d.metrics.events24h}>
 <Metric title={t('activeUsers')} value={f.number(d.metrics.activeUsers)} icon="users" caption={t('activeContext',{roles:d.metrics.activeRoles,orgs:d.metrics.userOrganizations})} to="/admin/accounts?state=active"/>
 <Metric title={t('organizations')} value={f.number(d.metrics.organizations)} icon="buildings" caption={t('organizationContext',{keys:d.metrics.activeKeys})} to="/admin/accounts?tab=organizations"/>
 <Metric title={t('syncKpi')} value={t('state.'+status)} icon="arrows-clockwise" caption={sources||undefined} text/>
 <Metric title={t('last24')} value={f.number(d.metrics.events24h)} icon="clipboard-text" to={'/admin/audit?'+auditQuery}/>
 </div><div className="admin-dashboard"><section className="imbc-card admin-section" data-admin-integrations><CardTitle>{t('integrations')}</CardTitle>
 {d.integrations.map(r=><div key={r.provider} className="admin-line"><div className="min-w-0"><div className="admin-inline"><strong>{provider(r.provider)}</strong><Badge tone={r.state==='accepted'?'success':r.state==='unavailable'?'danger':r.state==='working'?'info':'neutral'} label={t('state.'+r.state)}/></div><p className="admin-secondary">{t('updated')}, {r.observedAt?f.dateTime(r.observedAt):t('noDate')}</p></div></div>)}
 </section><section className="imbc-card admin-section"><CardTitle action={<Link className={buttonClass({small:true})} to="/admin/audit">{t('allAudit')} <Icon name="arrow-right"/></Link>}>{t('critical')}</CardTitle>
 {!d.critical.length?<p className="admin-secondary">{t('emptyCritical')}</p>:d.critical.map(r=><div key={r.id} className="admin-line"><div><Link className="text-primary hover:underline font-medium text-left" to={'/admin/audit?event='+r.id}>{t('event.'+r.kind)}</Link><p className="admin-secondary">{/* B-20: the initiator, then the time; an unnamed one is said so, not left out. */}{r.actorLabel??t('unknownActor')}, <time dateTime={r.at} className="tabular-nums">{f.dateTime(r.at)}</time></p></div>{r.kind==='denied'||r.kind==='failed'?<Badge tone={r.kind==='denied'?'warning':'danger'} label={result('result.'+r.kind)}/>:null}</div>)}
 </section></div></>;
 return analytics?<OverviewWorkspace authority={authority} role="administrator" lead={lead}/>
  :<section data-screen="ADM-01" className="space-y-5"><PageTitle title={t('overview')}/><div className="space-y-5" data-overview-lead="">{lead}</div></section>;
}
