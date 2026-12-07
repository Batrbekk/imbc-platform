// ADM-03 «Каталог» администратора. Delta v1.4 (решение владельца 30.11.2026, вместо ADM-06): вкладка
// «Производители» — общий каталог прототипа (`workspace.renderManufacturers(cap)`), строка открывает профиль компании;
// `companyMenuItems` добавляет «Синхронизировать Adata и e-Ondiris» (решение владельца 30.11.2026) и «Деактивировать компанию». Деактивированные компании в каталог не попадают, поэтому
// их список с «Восстановить компанию» идёт после выдачи (АД-10).
import {adminRegistryPage,adminRegistryReceipt,CATALOG_DOWNLOAD_CONTEXT_HEADER,can,catalogDownloadContext,type AdminRegistryRow} from '@imbc/contracts';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {lazy,Suspense,useEffect,useEffectEvent,useState} from 'react';
import {Navigate,useLocation,useNavigate,useSearchParams} from 'react-router';
import {useTranslations} from 'use-intl';
import {PageTitle} from '@/components/app/page-title';
import {SessionStatus} from '@/components/auth/session-status';
import {catalogSessionProof,readCatalog,useCatalogSessionInvalidated,type CatalogAuthority} from '@/features/catalog-downloads/session-proof';
import {EmbeddedCataloguePage} from '@/features/catalogue/catalogue-page';
import {useFormat} from '@/i18n/format';
import {api,ApiError} from '@/lib/api';
import {useLiveRefresh,WORKFLOW_REFRESH_MS} from '@/lib/live-refresh';
import {useMe,meKey} from '@/lib/session';
import {Button} from '@/portal/ui/button';
import {DataTable} from '@/portal/ui/data-table';
import {ErrorState} from '@/portal/ui/error-state';
import {MobileCardList,MobileRowCard} from '@/portal/ui/mobile-cards';
import {Pagination} from '@/portal/ui/pagination';
import {Panel} from '@/portal/ui/panel';
import {RowMenu} from '@/portal/ui/row-menu';
import {useSmallScreen} from '@/portal/ui/use-small-screen';
import {Tabs} from '@/portal/ui/tabs';
import {CompanySyncPanel,type CompanySyncTarget} from './company-sync';

// Вкладка «Локализация» грузит реестр проектов отдельным куском: каталог не ждёт его кода.
const AdministratorProjects=lazy(()=>import('@/features/role-projects/page').then(m=>({default:m.AdministratorProjects})));

export function AdminRegistry(){
 // The embedded catalogue revalidates the session itself; waiting for each refetch here would remount it in a loop.
 const me=useMe(),client=useQueryClient(),invalid=useCatalogSessionInvalidated(client),t=useTranslations('adminRegistry');
 const a=me.data;
 if(!a||me.isError||invalid)return <SessionStatus error={me.isError||invalid} retry={()=>void me.refetch()}/>;
 if(a.user.role!=='administrator'||a.user.organizationType!=='imbc'||!a.gates.mfa||!a.gates.responsibility||a.gates.initialNdaRequired||!can(a.user.role,'accounts.manage'))return <p role="alert">{t('denied')}</p>;
 // Keyed by owner only: a new session proof refreshes the queries but must not remount the embedded catalogue.
 const authority={identity:catalogDownloadContext(a.user),proof:client.getQueryState(meKey)?.dataUpdateCount??0};
 return <Registry key={authority.identity} authority={authority} catalogue={!!can(a.user.role,'catalog.search')}/>;
}

type Intent={row:AdminRegistryRow;key:string};

function Registry({authority,catalogue}:{authority:CatalogAuthority;catalogue:boolean}){
 const t=useTranslations('adminRegistry'),client=useQueryClient(),[search]=useSearchParams(),small=useSmallScreen(),localization=useLocation().pathname.startsWith('/admin/catalog/localization');
 const [intent,setIntent]=useState<Intent|null>(null),[lookup,setLookup]=useState<{profileId:string;bin:string|null;name:string}|null>(null),[sync,setSync]=useState<CompanySyncTarget|null>(null);
 const [wasSmall,setWasSmall]=useState(small);if(wasSmall!==small){setWasSmall(small);setIntent(null);setLookup(null);setSync(null);}
 const canSync=can('administrator','external_sync.run')!==null;
 const refresh=()=>client.invalidateQueries({predicate:q=>q.queryKey[0]==='catalog'});
 // ADM-03, прототип `#admin/catalog`: вкладки «Производители / Локализация» под заголовком (решение владельца 06.12.2026).
 // Пункт меню «Локализация» (/lps, замечание IMBC 03.12.2026) остаётся: вкладка показывает тот же реестр проектов.
 if(search.get('tab')==='localization')return <Navigate to="/admin/catalog/localization" replace/>;
 const tabs=<CatalogTabs current={localization?'localization':'manufacturers'}/>;
 if(localization)return <Suspense fallback={<SessionStatus/>}><AdministratorProjects navigation={tabs}/></Suspense>;
 const confirm=!small&&intent?<Confirm key={intent.key} intent={intent} authority={authority} dismiss={()=>setIntent(null)} refresh={refresh}/>:null;
 const resolving=lookup&&!intent?<ResolveRow key={lookup.profileId} target={lookup} authority={authority} found={row=>{setLookup(null);setIntent({row,key:crypto.randomUUID()});}} cancel={()=>setLookup(null)}/>:null;
 if(!catalogue)return <section data-screen="ADM-03" className="space-y-5"><PageTitle title={t('title')}/><Archived authority={authority} restore={row=>setIntent({row,key:crypto.randomUUID()})}/>{confirm}</section>;
 return <>
  <EmbeddedCataloguePage
   tabs={tabs}
   menuExtras={(row,isSmall)=>isSmall?[]:[...(canSync?[{id:'company-sync',label:t('syncCompany'),icon:'arrows-clockwise',onSelect:()=>setSync({profileId:row.profileId,name:row.nameRu})}]:[]),{id:'company-toggle',label:t('archiveCompany'),icon:'power',danger:true,onSelect:()=>setLookup({profileId:row.profileId,bin:row.bin??null,name:row.nameRu})}]}
   after={<Archived authority={authority} restore={row=>setIntent({row,key:crypto.randomUUID()})}/>}/>
  {resolving}{confirm}
  {!small&&sync&&<CompanySyncPanel key={sync.profileId} target={sync} onClose={()=>setSync(null)}/>}
 </>;
}

/** Вкладки «Каталога» администратора, как `#admin/catalog` прототипа: «Производители» и «Локализация». */
function CatalogTabs({current}:{current:'manufacturers'|'localization'}){
 const t=useTranslations('adminRegistry'),shell=useTranslations('portal.shell'),navigate=useNavigate();
 return <Tabs scope={shell('catalog')} items={[['manufacturers',t('manufacturers')],['localization',t('localization')]]} current={current}
  onChange={value=>void navigate(value==='localization'?'/admin/catalog/localization':'/admin/catalog')}/>;
}

/** Строка реестра (версия и состояние) для компании из каталога: подтверждение меняет именно её (OCC, ADM-03). */
function ResolveRow({target,authority,found,cancel}:{target:{profileId:string;bin:string|null;name:string};authority:CatalogAuthority;found:(row:AdminRegistryRow)=>void;cancel:()=>void}){
 const client=useQueryClient(),common=useTranslations('common');
 const args=new URLSearchParams({offset:'0',limit:'100',state:'all',q:(target.bin??target.name).slice(0,150)});
 const q=useQuery({queryKey:['catalog',authority.identity,authority.proof,'admin-registry-row',target.profileId],gcTime:0,retry:false,
  queryFn:async({signal})=>{const page=adminRegistryPage.parse(await readCatalog(client,authority,'/v1/admin/portal/manufacturers?'+args,signal));const row=page.items.find(r=>r.id===target.profileId);if(!row)throw new Error('missing');return row;}});
 const row=q.isSuccess?q.data:undefined,select=useEffectEvent(found);
 useEffect(()=>{if(row)select(row);},[row]);
 return <Panel open title={common('loading')} icon="power" onClose={cancel} dirty={false}>{q.isError?<ErrorState onRetry={()=>void q.refetch()}/>:<p role="status">{common('loading')}</p>}</Panel>;
}

/** Деактивированные компании (`state=archived`) и «Восстановить компанию»; блок скрыт, пока таких нет. */
function Archived({authority,restore}:{authority:CatalogAuthority;restore:(row:AdminRegistryRow)=>void}){
 const t=useTranslations('adminRegistry'),fmt=useFormat(),client=useQueryClient(),small=useSmallScreen();
 const [page,setPage]=useState(1),limit=10;
 const args=new URLSearchParams({offset:String((page-1)*limit),limit:String(limit),state:'archived'});
 const query=useQuery({queryKey:['catalog',authority.identity,authority.proof,'admin-registry',args.toString()],gcTime:0,
  queryFn:async({signal})=>adminRegistryPage.parse(await readCatalog(client,authority,'/v1/admin/portal/manufacturers?'+args,signal))});
 useLiveRefresh(true,WORKFLOW_REFRESH_MS,async()=>{await query.refetch({cancelRefetch:false,throwOnError:true});});
 if(query.isError)return <ErrorState onRetry={()=>void query.refetch()}/>;
 const data=query.data;if(!data||!data.total)return null;
 const menu=(r:AdminRegistryRow)=>small?null:<RowMenu name={r.name} items={[{id:'company-toggle',label:t('restoreCompany'),icon:'power',onSelect:()=>restore(r)}]}/>;
 const pager=<Pagination scope="admin-archived" page={page} pageSize={limit} total={data.total} onPage={setPage}/>;
 return <section className="space-y-3" data-admin-archived="" data-total={data.total}>
  <div><h2 className="section-title">{t('archivedTitle')}</h2><p className="section-subtitle">{t('archivedSub')}</p></div>
  {small?<div className="imbc-card overflow-hidden"><MobileCardList label={t('archivedTitle')}>{data.items.map(r=><MobileRowCard key={r.id} title={r.name} fields={[{label:t('bin'),value:r.bin??'—'},{label:t('updated'),value:fmt.dateTime(r.updatedAt)}]}/>)}</MobileCardList>{pager}</div>
  :<DataTable rows={data.items} rowKey={r=>r.id} columnWidths={[46,24,22,8]} columns={[
   {id:'manufacturer',header:t('name'),cell:r=><span className="font-medium" translate="no">{r.name}</span>},
   {id:'bin',header:t('bin'),cell:r=><span className="tabular-nums">{r.bin??'—'}</span>},
   {id:'updated',header:t('updated'),cell:r=>fmt.dateTime(r.updatedAt)}]} rowActions={r=>menu(r)} empty={null} footer={pager}/>}
 </section>;
}

export function Confirm({intent,authority,dismiss,refresh}:{intent:Intent;authority:CatalogAuthority;dismiss:()=>void;refresh:()=>Promise<unknown>}){
 const client=useQueryClient(),t=useTranslations('adminRegistry'),ui=useTranslations('portal.ui'),[busy,setBusy]=useState(false),[error,setError]=useState<'conflict'|'failed'|null>(null);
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
 return <Panel open title={action} icon="power" onClose={()=>{if(!busy)dismiss();}} dirty={false} footer={<><Button label={ui('cancel')} onClick={dismiss} disabled={busy}/><Button primary={row.archived} danger={!row.archived} label={action} disabled={busy||error==='conflict'} onClick={()=>void submit()}/></>}><strong>{row.name}</strong><p>{t(row.archived?'restoreBody':'archiveBody')}</p>{error&&<p role="alert">{t(error)}</p>}</Panel>;
}
