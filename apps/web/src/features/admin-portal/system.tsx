import {PortalPageTitle} from '@/portal/ui/page-title';
import {adminOperatorsSchema,can,catalogDownloadContext} from '@imbc/contracts';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {useSearchParams} from 'react-router';
import {useTranslations} from 'use-intl';
import {PageTitle} from '@/components/app/page-title';
import {SessionStatus} from '@/components/auth/session-status';
import {AdminPullAccess} from '@/features/admin-pull-access/panel';
import {readCatalog,useCatalogSessionInvalidated,type CatalogAuthority} from '@/features/catalog-downloads/session-proof';
import {meKey,useMe} from '@/lib/session';
import {WORKFLOW_REFRESH_MS,useLiveRefresh} from '@/lib/live-refresh';
import {ErrorState} from '@/portal/ui/error-state';
import {Tabs} from '@/portal/ui/tabs';
import {PortalReferences} from './references';
import {PortalSettings} from './settings';
import {AdminIntegrations} from './integrations';
import {OrgChartSampleCard} from '@/routes/app/org-chart-sample-card';
import {useSmallScreen} from '@/portal/ui/use-small-screen';
export function AdminSystem(){
 const me=useMe({revalidateSensitiveView:true}),client=useQueryClient(),invalid=useCatalogSessionInvalidated(client),[params,setParams]=useSearchParams(),t=useTranslations('adminSystem');
 if(!me.data||me.isFetching||me.isError||invalid)return <SessionStatus error={me.isError||invalid} retry={()=>void me.refetch()}/>;
 const {user,gates}=me.data;if(user.role!=='administrator'||user.organizationType!=='imbc'||!gates.mfa||!gates.responsibility||gates.initialNdaRequired||!can(user.role,'pull_api.manage'))return <p role="alert">{t('denied')}</p>;
 const authority={identity:catalogDownloadContext(user),proof:client.getQueryState(meKey)?.dataUpdateCount??0};
 const tab=params.get('tab')==='settings'?'settings':params.get('tab')==='references'?'references':'api';
 return <section className="admin-page space-y-5" data-screen="ADM-05"><PageTitle title={t('system')}/><PortalPageTitle title={t('system')}/>
 <Tabs className="access-tabs" scope={t('system')} current={tab} items={['api','references','settings'].map(k=>[k,t('tab.'+k)] as const)} onChange={v=>setParams(v==='api'?{}:{tab:v},{replace:true})}/>
 {tab==='api'?<Keys key={authority.identity+':'+authority.proof} authority={authority} initialOrg={params.get('org')}/>:tab==='references'?<><PortalReferences/><AdminIntegrations/><ReferencesOrgChart/></>:<PortalSettings key={authority.identity+':'+authority.proof} authority={authority}/>}</section>;
}
function Keys({authority,initialOrg}:{authority:CatalogAuthority;initialOrg:string|null}){
 const client=useQueryClient(),c=useTranslations('common');const q=useQuery({queryKey:['catalog',authority.identity,authority.proof,'admin-operator-list'],gcTime:0,
 queryFn:async({signal})=>adminOperatorsSchema.parse(await readCatalog(client,authority,'/v1/admin/portal/operators',signal))});
 useLiveRefresh(true,WORKFLOW_REFRESH_MS,async()=>{await q.refetch({cancelRefetch:false,throwOnError:true});});
 if(q.isError)return <ErrorState onRetry={()=>void q.refetch()}/>;if(!q.isSuccess)return <p role="status">{c('loading')}</p>;
 return <div className="space-y-5" data-cabinet-result="admin-operator-list" data-total={q.data.items.length}><AdminPullAccess portal initialOrg={initialOrg} organizations={q.data.items}/></div>;
}

/** ADM-11: образец оргструктуры — блок ТЗ сверх прототипа; стоит после блоков прототипа (таблица, «Статус интеграций»). */
function ReferencesOrgChart(){
 const me=useMe(),small=useSmallScreen(),role=me.data?.user.role;
 return <OrgChartSampleCard canManage={role!==undefined&&can(role,'reference.manage')!==null&&!small}/>;
}
