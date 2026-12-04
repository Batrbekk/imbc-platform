import { can,LPS_OPERATOR_SORT_COLUMNS,type LpsOperatorEntry,type LpsOperatorQuery,type LpsOperatorDashboard,type LpsProject,type LpsOperatorProject,type LpsProjectOverview } from "@imbc/contracts";
import { keepPreviousWithin } from "@/lib/keep-previous";
import { useQuery,useQueryClient } from "@tanstack/react-query";
import { useCallback,useEffect,useRef,useState } from "react";
import { useSearchParams } from "react-router";
import { useLocale,useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { SessionStatus } from "@/components/auth/session-status";
import { Alert,AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle } from "@/components/ui/dialog";
import { Select,SelectContent,SelectItem,SelectTrigger,SelectValue } from "@/components/ui/select";
import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { meKey,useMe,type Me } from "@/lib/session";
import { lpsOperatorApi,lpsProjectsApi } from "./api";
import { OperatorLpsDashboard } from "./dashboard";
import { OperatorLpsFilters } from "./filters";
import { changeOperatorLpsParams,operatorLpsRequest,readOperatorLpsParams } from "./params";
import { SMALL_SCREEN_QUERY } from "@/portal/ui/use-small-screen";
import { OperatorLpsTable } from "./table";
import { OperatorLpsValue } from "./values";
import { ErrorState } from "@/portal/ui/error-state";
import { Button as PortalButton } from "@/portal/ui/button";
import { LocalizationProjects,ProjectDetails } from "./projects";
import { OperatorProjectAttachments,OperatorProjectFields } from "./project-record";
const isProject=(value:LpsOperatorEntry|LpsProject):value is LpsProject=>'potential' in value;
const isProjectOverview=(value:LpsOperatorDashboard|LpsProjectOverview):value is LpsProjectOverview=>'potentialByStatus' in value;
const terminal=(error:unknown)=>error instanceof ApiError&&[401,403,404].includes(error.status);
export function OperatorLpsPage({projectMode=false}:{projectMode?:boolean}={}){
  const [initialPhonePage]=useState(()=>typeof window!=="undefined"&&window.matchMedia(SMALL_SCREEN_QUERY).matches);
  const api=projectMode?lpsProjectsApi:lpsOperatorApi;
  const me=useMe(),client=useQueryClient(),t=useTranslations('lpsOperator'),p=useTranslations('lpsProjects'),locale=useLocale(),format=useFormat(),[search,setSearch]=useSearchParams();
  const [epoch,setEpoch]=useState(0),[lifetime]=useState(()=>crypto.randomUUID()),[selected,setSelected]=useState<string|null>(null),trigger=useRef<HTMLElement|null>(null);
  const [refusal,setRefusal]=useState<{error:unknown;detailId:string|null}|null>(null),refusalRef=useRef<typeof refusal>(null),refusalVersion=useRef(0);
  const [recovering,setRecovering]=useState(false),[recoveryError,setRecoveryError]=useState<unknown>(null),epochRef=useRef(0),alive=useRef(true),intent=useRef(0),recoverySequence=useRef(0),recoveryAbort=useRef<AbortController|null>(null);
  const scopeOf=(user:Me['user']|undefined)=>user?`${user.id}:${user.organizationId}:${user.organizationType}:${user.role}`:'none';
  const user=me.data?.user,scope=scopeOf(user),searchSignature=search.toString();
  const advance=useCallback(()=>{epochRef.current++;setEpoch(epochRef.current);setSelected(null);},[]);
  const refuse=useCallback((error:unknown,detailId:string|null)=>{refusalVersion.current++;const value={error,detailId:detailId??refusalRef.current?.detailId??null};refusalRef.current=value;setRefusal(value);},[]);
  useEffect(()=>{const lifetimeIntent=intent;alive.current=true;return()=>{alive.current=false;lifetimeIntent.current++;recoveryAbort.current?.abort();};},[]);
  useEffect(()=>{intent.current++;recoveryAbort.current?.abort();},[scope,searchSignature,locale]);
  // Remember actual terminal observations, including403→503 batched before React renders.
  // A later ordinary success/error or Me200 cannot erase this refusal.
  useEffect(()=>client.getQueryCache().subscribe(event=>{
    if(event.type!=='updated')return;
    if(event.query.queryKey[0]==='auth'&&event.query.queryKey[1]==='me'&&event.action.type==='success'){advance();return;}
    const currentMe=client.getQueryData<Me>(meKey),currentUser=currentMe?.user,currentScope=currentUser?`${currentUser.id}:${currentUser.organizationId}:${currentUser.organizationType}:${currentUser.role}`:'none';
    if(event.query.queryKey[0]!=='lps-operator'||event.query.queryKey[1]!==`${currentScope}:${lifetime}:${epochRef.current}`)return;
    const actualError=event.action.type==='error'||event.action.type==='setState'&&event.action.state.error!==undefined;
    if(actualError&&terminal(event.query.state.error))refuse(event.query.state.error,event.query.queryKey[2]==='detail'?String(event.query.queryKey[3]):null);
  }),[client,lifetime,advance,refuse]);
  const allowed=!!user&&user.role==='operator'&&user.organizationType==='operator'&&me.data!.gates.mfa&&me.data!.gates.responsibility&&!!can(user.role,'lps.read');
  const proof=`${scope}:${lifetime}:${epoch}`,parsed=readOperatorLpsParams(search,locale,projectMode,initialPhonePage),query=parsed.success?parsed.data:null;
  const enabled=allowed&&!me.isError&&!me.isFetching&&!!query,view=!projectMode&&search.get('view')==='dashboard'?'dashboard':'table';
  // Owner's remarks 03.12.2026: a new filter, sort or page keeps the shown rows and figures until the answer — only within
  // the same proof (account, page lifetime and epoch); a refusal or a new epoch never inherits them.
  const table=useQuery({queryKey:['lps-operator',proof,'entries',query],enabled:enabled&&view==='table',retry:false,gcTime:0,placeholderData:keepPreviousWithin(['lps-operator',proof,'entries']),queryFn:({signal})=>api.entries(operatorLpsRequest(query!),signal)});
  const dashboard=useQuery({queryKey:['lps-operator',proof,'dashboard',query&&operatorLpsRequest(query,true)],enabled:enabled&&(projectMode||view==='dashboard'),retry:false,gcTime:0,placeholderData:keepPreviousWithin(['lps-operator',proof,'dashboard']),queryFn:({signal})=>api.dashboard(operatorLpsRequest(query!,true),signal)});
  const facets=useQuery({queryKey:['lps-operator',proof,'facets',locale],enabled,retry:false,gcTime:0,queryFn:({signal})=>api.dashboard(new URLSearchParams({locale}).toString(),signal)});
  const details=useQuery({queryKey:['lps-operator',proof,'detail',selected,locale],enabled:enabled&&!!selected,retry:false,gcTime:0,queryFn:({signal})=>api.entry(selected!,locale,signal)});
  const failed=[table,dashboard,facets,details].find(result=>result.isError&&terminal(result.error));
  const failedError=failed?.error,failedDetailId=details===failed?selected:null;
  useEffect(()=>{if(failedError&&!refusalRef.current)refuse(failedError,failedDetailId);},[failedError,failedDetailId,refuse]);
  const change=(patch:Record<string,string|string[]|null>,reset=true)=>setSearch(current=>changeOperatorLpsParams(current,patch,reset));
  const close=()=>{setSelected(null);queueMicrotask(()=>trigger.current?.focus());};
  const title=<PageTitle title={projectMode?p('title'):t('title')}/>;
  const retry=async()=>{
    if(!query||recovering)return;
    const sequence=++recoverySequence.current,controller=new AbortController();recoveryAbort.current?.abort();recoveryAbort.current=controller;
    const wantedIntent=intent.current,wantedScope=scope,version=refusalVersion.current,heldDetail=refusalRef.current?.detailId??selected;
    const active=()=>alive.current&&sequence===recoverySequence.current&&wantedIntent===intent.current&&!controller.signal.aborted;
    setRecovering(true);setRecoveryError(null);
    try{
      // The installed shared reader returns genuine fresh Me or rejects; it never returns
      // a cancelled stale result as fresh Me. It fences its own cache publication.
      await client.cancelQueries({queryKey:meKey,exact:true},{silent:true,revert:false});
      if(!active())return;
      const fresh=await client.fetchQuery<Me>({queryKey:meKey,staleTime:0});
      const state=client.getQueryState<Me>(meKey),dataCount=state?.dataUpdateCount,errorCount=state?.errorUpdateCount,checkedEpoch=epochRef.current;
      const valid=()=>active()&&scopeOf(fresh.user)===wantedScope&&fresh.user.role==='operator'&&fresh.user.organizationType==='operator'&&fresh.gates.mfa&&fresh.gates.responsibility&&
        client.getQueryData(meKey)===fresh&&client.getQueryState(meKey)?.status==='success'&&client.getQueryState(meKey)?.dataUpdateCount===dataCount&&client.getQueryState(meKey)?.errorUpdateCount===errorCount&&
        epochRef.current===checkedEpoch&&refusalVersion.current===version;
      if(!valid())return;
      // A retained failed detail must also be proven. Me200/list200 alone cannot clear it.
      const reads:Promise<unknown>[]=[view==='table'?api.entries(operatorLpsRequest(query),controller.signal):api.dashboard(operatorLpsRequest(query,true),controller.signal),api.dashboard(new URLSearchParams({locale}).toString(),controller.signal)];
      if(projectMode)reads.push(api.dashboard(operatorLpsRequest(query,true),controller.signal));
      if(heldDetail)reads.push(api.entry(heldDetail,locale,controller.signal));
      // A current terminal response revokes access immediately, without waiting
      // for a slower sibling. Cancel only this obsolete recovery proof group.
      const guardedReads=reads.map(read=>read.catch(error=>{
        if(valid()&&terminal(error)){refuse(error,heldDetail);controller.abort();}
        throw error;
      }));
      const results=await Promise.allSettled(guardedReads);
      if(!valid())return;
      // Every current probe refusal wins over a transient failure, regardless of
      // request order. A busy list cannot hide a concurrently denied facet/detail.
      const failures=results.filter((result):result is PromiseRejectedResult=>result.status==='rejected');
      const denied=failures.filter(result=>terminal(result.reason));
      if(denied.length){refuse(denied[0]!.reason,heldDetail);return;}
      if(failures.length){setRecoveryError(failures[0]!.reason);return;}
      // Direct probe results are not cached. Advance to empty fresh query keys only after
      // every relevant200 and the final identity/lifetime/intent check succeeds.
      refusalRef.current=null;setRefusal(null);setRecoveryError(null);advance();
    }catch(error){if(active()){if(terminal(error))refuse(error,heldDetail);else setRecoveryError(error);}}
    finally{if(alive.current&&sequence===recoverySequence.current)setRecovering(false);}
  };
  const failure=(error:unknown)=>{const key=error instanceof ApiError?(terminal(error)?'forbidden':error.status===503?'busy':error.status===400?'invalidFilters':'unexpected'):'unexpected';if(projectMode)return <ErrorState title={t(key)} onRetry={()=>{if(!recovering)void retry();}}/>;return <Alert variant="destructive"><AlertDescription className="flex flex-wrap items-center gap-3">{t(key)}<Button variant="outline" disabled={recovering} onClick={()=>void retry()}>{recovering?t('loading'):t('retry')}</Button></AlertDescription></Alert>;};
  if(!me.data||me.isError||me.isFetching)return <>{title}<SessionStatus error={me.isError} retry={()=>void me.refetch()}/></>;
  if(!allowed&&projectMode)return <>{title}<p className="error-retry" role="alert">{t('forbidden')}</p></>;
  if(!allowed)return <>{title}<Alert variant="destructive"><AlertDescription>{t('forbidden')}</AlertDescription></Alert></>;
  if(refusal||failed)return <>{title}{failure(refusal?.error??failed!.error)}</>;
  if(!query&&projectMode)return <>{title}<h1 className="page-title">{p('title')}</h1><div role="alert" className="error-retry">{t('invalidFilters')} <PortalButton label={t('clear')} onClick={()=>setSearch({})}/></div></>;
  if(!query)return <>{title}<h1 className="text-2xl font-semibold">{t('title')}</h1><Alert variant="destructive"><AlertDescription>{t('invalidFilters')}</AlertDescription></Alert><Button onClick={()=>setSearch({})}>{t('clear')}</Button></>;
  if(projectMode&&'potentials' in query) {
    const terminalDetail=details.data&&isProject(details.data)?details.data:null;
    // Owner decision 30.11.2026 (delta v1.4, instead of LPS-09): the operator's card carries every field of the record.
    const record=terminalDetail&&'details' in terminalDetail?(terminalDetail as LpsOperatorProject).details:undefined;
    const projectItems=table.data?.items.filter(isProject)??[];
    const projectOverview=dashboard.data&&isProjectOverview(dashboard.data)?dashboard.data:null;
    const projectFacets=facets.data&&isProjectOverview(facets.data)?facets.data:null;
    const projectError=(table.isError&&table.error)||(dashboard.isError&&dashboard.error)||(facets.isError&&facets.error)||recoveryError;
    return <>{title}<LocalizationProjects
      query={query} items={projectItems} total={table.data?.total}
      overview={projectOverview} facets={projectFacets} pending={table.isPending||dashboard.isPending||facets.isPending}
      busy={table.isPlaceholderData||dashboard.isPlaceholderData}
      cards={search.get('view')==='cards'} change={change} clear={()=>setSearch({})}
      open={(id,element)=>{trigger.current=element;setSelected(id);}} error={projectError?failure(projectError):null}
    />{selected&&<ProjectDetails row={terminalDetail} close={close} status={details.isError?failure(details.error):null}
      details={record}
      internal={record?<OperatorProjectFields details={record}/>:undefined}
      attachments={terminalDetail?<OperatorProjectAttachments key={terminalDetail.id} entryId={terminalDetail.id}/>:undefined}/>}</>;
  }
  const legacyQuery=query as LpsOperatorQuery;
  const result=view==='table'?table:dashboard;
  const detailData:LpsOperatorEntry|undefined=details.data;
  return <div className="mx-auto flex min-w-0 max-w-7xl flex-col gap-4">{title}<header><h1 className="text-2xl font-semibold">{t('title')}</h1><p className="mt-2 text-sm text-muted-foreground">{t('description')}</p></header><div className="flex flex-wrap gap-2"><Button variant={view==='table'?'default':'outline'} aria-pressed={view==='table'} onClick={()=>change({view:'table'},false)}>{t('table')}</Button><Button variant={view==='dashboard'?'default':'outline'} aria-pressed={view==='dashboard'} onClick={()=>change({view:'dashboard'},false)}>{t('dashboard')}</Button></div>
    {recoveryError?failure(recoveryError):null}
    {facets.isError?failure(facets.error):facets.data?<OperatorLpsFilters key={`${query.q}:${query.lastUpdatedFrom}:${query.lastUpdatedTo}`} query={legacyQuery} facets={facets.data} change={change} clear={()=>setSearch(view==='dashboard'?{view:'dashboard'}:{})}/>:<p role="status">{t('loading')}</p>}
    {result.isError?failure(result.error):result.isPending?<p role="status">{t('loading')}</p>:view==='dashboard'&&dashboard.data?<OperatorLpsDashboard data={dashboard.data} drilldown={(key,id)=>change({[key]:[id],view:'table'})}/>:table.data?<><p role="status">{t('found',{count:table.data.total,total:format.number(table.data.total)})}</p>{table.data.items.length?<OperatorLpsTable rows={table.data.items} query={legacyQuery} sort={column=>change({sort:column,direction:query.sort===column&&query.direction==='asc'?'desc':'asc'})} open={(id,element)=>{trigger.current=element;setSelected(id);}}/>:<p className="rounded-lg border border-dashed p-6">{t('empty')}</p>}<div className="flex flex-wrap items-center justify-between gap-3"><span>{t('page',{page:format.number(Math.floor(query.offset/query.limit)+1),pages:format.number(Math.max(1,Math.ceil(table.data.total/query.limit)))})}</span><div className="flex flex-wrap items-center gap-2"><Select value={query.limit} items={[...new Set([25,50,100,200,query.limit])].map(value=>({value,label:format.number(value)}))} onValueChange={value=>{if(value!==null)change({limit:String(value)});}}><SelectTrigger aria-label={t('pageSize')}><SelectValue/></SelectTrigger><SelectContent>{[...new Set([25,50,100,200,query.limit])].map(value=><SelectItem value={value} key={value}>{format.number(value)}</SelectItem>)}</SelectContent></Select><Button variant="outline" disabled={table.isFetching||query.offset===0} onClick={()=>change({offset:String(Math.max(0,query.offset-query.limit))},false)}>{t('previous')}</Button><Button variant="outline" disabled={table.isFetching||query.offset+query.limit>=table.data.total} onClick={()=>change({offset:String(query.offset+query.limit)},false)}>{t('next')}</Button></div></div></>:null}
    {selected&&<Dialog open onOpenChange={open=>{if(!open)close();}}><DialogContent showCloseButton={false} className="min-w-0 grid-cols-[minmax(0,1fr)] max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-3xl [&>*]:min-w-0"><DialogHeader><DialogTitle>{t('details')}</DialogTitle><DialogDescription>{t('description')}</DialogDescription></DialogHeader>{details.isError?failure(details.error):detailData?<dl className="grid min-w-0 gap-4 sm:grid-cols-2">{LPS_OPERATOR_SORT_COLUMNS.map(column=><div key={column} className="min-w-0"><dt className="text-sm text-muted-foreground">{t(`columns.${column}`)}</dt><dd className="mt-1 whitespace-pre-wrap wrap-anywhere"><OperatorLpsValue row={detailData} column={column}/></dd></div>)}</dl>:<p role="status">{t('loading')}</p>}<Button variant="outline" onClick={close}>{t('close')}</Button></DialogContent></Dialog>}
  </div>;
}
