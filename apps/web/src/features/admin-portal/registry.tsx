import {adminRegistryPage,adminRegistryReceipt,CATALOG_DOWNLOAD_CONTEXT_HEADER,can,catalogDownloadContext,type AdminRegistryRow} from '@imbc/contracts';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';
import {useSearchParams} from 'react-router';
import {useTranslations} from 'use-intl';
import {PageTitle} from '@/components/app/page-title';
import {SessionStatus} from '@/components/auth/session-status';
import {catalogSessionProof,readCatalog,useCatalogSessionInvalidated,type CatalogAuthority} from '@/features/catalog-downloads/session-proof';
import {useFormat} from '@/i18n/format';
import {api,ApiError} from '@/lib/api';
import {useLiveRefresh,WORKFLOW_REFRESH_MS} from '@/lib/live-refresh';
import {useMe,meKey} from '@/lib/session';
import {Badge} from '@/portal/ui/badge';
import {Button} from '@/portal/ui/button';
import {Choice} from '@/portal/ui/choice';
import {DataTable} from '@/portal/ui/data-table';
import {EmptyFiltered} from '@/portal/ui/empty-state';
import {ErrorState} from '@/portal/ui/error-state';
import {MobileCardEmpty,MobileCardList,MobileRowCard} from '@/portal/ui/mobile-cards';
import {Pagination} from '@/portal/ui/pagination';
import {Panel} from '@/portal/ui/panel';
import {RowMenu} from '@/portal/ui/row-menu';
import {SearchInput} from '@/portal/ui/search-input';
import {Tabs} from '@/portal/ui/tabs';
import {useSmallScreen} from '@/portal/ui/use-small-screen';
import {LpsPage} from '@/routes/app/lps';

export function AdminRegistry(){
 const me=useMe({revalidateSensitiveView:true}),client=useQueryClient(),invalid=useCatalogSessionInvalidated(client),t=useTranslations('adminRegistry');
 const a=me.data;
 if(!a||me.isError||me.isFetching||invalid)return <SessionStatus error={me.isError||invalid} retry={()=>void me.refetch()}/>;
 if(a.user.role!=='administrator'||a.user.organizationType!=='imbc'||!a.gates.mfa||!a.gates.responsibility||a.gates.initialNdaRequired||!can(a.user.role,'accounts.manage'))return <p role="alert">{t('denied')}</p>;
 const authority={identity:catalogDownloadContext(a.user),proof:client.getQueryState(meKey)?.dataUpdateCount??0};
 return <Registry key={authority.identity+':'+authority.proof} authority={authority}/>;
}
const filters=['all','active','published','archived'] as const;
function Registry({authority}:{authority:CatalogAuthority}){
 const t=useTranslations('adminRegistry'),ui=useTranslations('portal.ui'),common=useTranslations('common'),fmt=useFormat();
 const client=useQueryClient(),[search,setSearch]=useSearchParams(),small=useSmallScreen();
 const tab=search.get('tab')==='localization'?'localization':'manufacturers';
 const state=filters.find(s=>s===search.get('state'))??'all',q=(search.get('q')??'').slice(0,150);
 const page=Math.max(1,Math.min(80001,Number(search.get('page'))||1)),limit=25;
 const change=(v:Record<string,string|undefined>)=>{const p=new URLSearchParams(search);for(const [key,val] of Object.entries(v))if(val)p.set(key,val);else p.delete(key);setSearch(p,{replace:true});};
 const args=new URLSearchParams({offset:String((page-1)*limit),limit:String(limit),state});if(q)args.set('q',q);
 const prefix=['catalog',authority.identity,authority.proof,'admin-registry'],query=useQuery({queryKey:[...prefix,args.toString()],enabled:tab==='manufacturers',gcTime:0,
 queryFn:async({signal})=>adminRegistryPage.parse(await readCatalog(client,authority,'/v1/admin/portal/manufacturers?'+args,signal))});
 useLiveRefresh(tab==='manufacturers',WORKFLOW_REFRESH_MS,async()=>{await query.refetch({cancelRefetch:false,throwOnError:true});});
 const [detail,setDetail]=useState<string|null>(null);
 const data=query.isSuccess?query.data:undefined;
 const row=detail&&data?data.items.find(x=>x.id===detail):undefined;
 const badge=(r:AdminRegistryRow)=><Badge key="status" label={t(r.archived?'archived':r.published?'published':'unpublished')} tone={r.archived?'neutral':r.published?'success':'info'}/>;
 const pagination=<Pagination page={page} pageSize={limit} total={data?.total??0} onPage={n=>change({page:n===1?undefined:String(n)})}/>;
 const empty=<EmptyFiltered onReset={()=>change({q:undefined,state:undefined,page:undefined})}/>;
 const [intent,setIntent]=useState<{row:AdminRegistryRow;key:string}|null>(null);
 const [wasSmall,setWasSmall]=useState(small);if(wasSmall!==small){setWasSmall(small);setIntent(null);setDetail(null);}
 return <section data-screen="ADM-03" data-register-total={data?.total} className="space-y-5">
 {tab==='manufacturers'&&<><PageTitle title={t('title')}/><div className="page-header"><h1 className="page-title">{t('title')}</h1><p className="section-subtitle">{t('subtitle')}</p></div></>}
 <Tabs scope={t('title')} items={[['manufacturers',t('manufacturers')],['localization',t('localization')]]} current={tab} onChange={v=>{setDetail(null);setIntent(null);setSearch(v==='localization'?{tab:v}:{},{replace:true});}}/>
 {tab==='localization'?<LpsPage/>:<><div className="filter-toolbar flex flex-wrap gap-2"><SearchInput value={q} onChange={v=>change({q:v||undefined,page:undefined})} placeholder={t('search')}/><Choice id="adm-manufacturer-state" value={state} options={filters.map(v=>({value:v,label:t('filter.'+v)}))} prefix={t('status')} onChange={v=>change({state:String(v),page:undefined})}/></div>
 {query.isError?<ErrorState onRetry={()=>void query.refetch()}/>:!data?<p role="status">{common('loading')}</p>:small?<><MobileCardList label={t('manufacturers')}>{data.items.length?data.items.map(r=><MobileRowCard key={r.id} title={r.name} open={{onClick:()=>setDetail(r.id),fa:'open-company',fv:r.id}} badges={[badge(r)]} fields={[{label:t('bin'),value:r.bin},{label:t('updated'),value:fmt.dateTime(r.updatedAt)}]}/>):<MobileCardEmpty>{empty}</MobileCardEmpty>}</MobileCardList>{pagination}</>:<DataTable rows={data.items} rowKey={r=>r.id} columns={[
 {id:'manufacturer',header:t('name'),cell:r=><button type="button" className="admin-detail-link" onClick={()=>setDetail(r.id)}>{r.name}</button>},
 {id:'bin',header:t('bin'),cell:r=>r.bin??'—'},{id:'status',header:t('status'),cell:badge},{id:'updated',header:t('updated'),cell:r=>fmt.dateTime(r.updatedAt)}
 ]} rowActions={r=><RowMenu name={r.name} items={[{id:'company-toggle',label:t(r.archived?'restoreCompany':'archiveCompany'),icon:'power',danger:!r.archived,onSelect:()=>setIntent({row:r,key:crypto.randomUUID()})}]}/>} empty={empty} footer={pagination}/>}
 {row&&<Panel open title={row.name} onClose={()=>setDetail(null)}><dl className="mobile-card-fields"><dt>{t('bin')}</dt><dd>{row.bin??'—'}</dd><dt>{t('status')}</dt><dd>{badge(row)}</dd><dt>{t('updated')}</dt><dd>{fmt.dateTime(row.updatedAt)}</dd></dl></Panel>}
 {!small&&intent&&<Confirm key={intent.key} intent={intent} authority={authority} dismiss={()=>setIntent(null)} refresh={()=>client.invalidateQueries({queryKey:prefix})} cancel={ui('cancel')}/>}</>}
 </section>;
}
function Confirm({intent,authority,dismiss,refresh,cancel}:{intent:{row:AdminRegistryRow;key:string};authority:CatalogAuthority;dismiss:()=>void;refresh:()=>Promise<unknown>;cancel:string}){
 const client=useQueryClient(),t=useTranslations('adminRegistry'),[busy,setBusy]=useState(false),[error,setError]=useState<'conflict'|'failed'|null>(null);
 const {row}=intent,action=t(row.archived?'restoreCompany':'archiveCompany');
 async function submit(){
  if(busy||error==='conflict'||window.matchMedia('(max-width: 768px)').matches)return;
  const proof=catalogSessionProof(client,authority.identity,authority.proof);if(!proof)return;
  setBusy(true);setError(null);
  try{const receipt=adminRegistryReceipt.parse(await api('/v1/admin/portal/manufacturers/'+row.id,{method:'PUT',json:{archived:!row.archived,version:row.version,operationKey:intent.key},headers:{[CATALOG_DOWNLOAD_CONTEXT_HEADER]:authority.identity}}));
   if(!proof.current())return;if(receipt.id!==row.id||receipt.version!==row.version+1||receipt.archived===row.archived)throw new Error('Unexpected administration receipt');
   await refresh();dismiss();
  }catch(e){if(!proof.current())return;if(e instanceof ApiError&&([401,403].includes(e.status)||e.code==='admin_context_changed')){proof.refuse(true);return;}
   if(e instanceof ApiError&&e.status===409){setError('conflict');await refresh();}else setError('failed');
  }finally{setBusy(false);}
 }
 return <Panel open title={action} icon="power" onClose={()=>{if(!busy)dismiss();}} dirty={false} footer={<><Button label={cancel} onClick={dismiss} disabled={busy}/><Button primary={row.archived} danger={!row.archived} label={action} disabled={busy||error==='conflict'} onClick={()=>void submit()}/></>}><strong>{row.name}</strong><p>{t(row.archived?'restoreBody':'archiveBody')}</p>{error&&<p role="alert">{t(error)}</p>}</Panel>;
}
