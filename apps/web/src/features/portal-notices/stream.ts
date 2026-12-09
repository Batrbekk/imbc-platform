import {catalogDownloadContext,destinationFor,noticeFeedPage,noticeSettings,type NoticeCategory,type NoticeEvent,type NoticeSort} from "@imbc/contracts";
import {useQuery,useQueryClient} from "@tanstack/react-query";
import {useEffect,useRef,useState} from "react";
import {useNavigate} from "react-router";
import {useLocale} from "use-intl";
import {api,ApiError} from "@/lib/api";
import {WORKFLOW_REFRESH_MS,useLiveRefresh,windowActive} from "@/lib/live-refresh";
import {meKey,type Me} from "@/lib/session";
export const scope=(me:Me)=>catalogDownloadContext(me.user);
const base="/v1/notifications";
const hdr=(ctx:string)=>({"x-imbc-notice-context":ctx});
export const key=(ctx:string)=>["personal-notices",ctx] as const;
/** Query of `GET /v1/notifications/feed` (0094): tab groups, unread, period, sort and text search. */
export type FeedQuery={limit:number;offset:number;events?:readonly NoticeEvent[];unread?:boolean;from?:string;to?:string;sort?:NoticeSort;q?:string;qEvents?:readonly NoticeEvent[]};
function feedPath(q:FeedQuery,lang:string){
 const p=new URLSearchParams({limit:String(q.limit),offset:String(q.offset)});
 if(q.events?.length)p.set("events",q.events.join(","));
 if(q.unread)p.set("unread","true");
 if(q.from)p.set("from",q.from);
 if(q.to)p.set("to",q.to);
 if(q.sort&&q.sort!=="recent")p.set("sort",q.sort);
 const text=q.q?.trim();
 if(text){p.set("q",text);if(q.qEvents?.length)p.set("qEvents",q.qEvents.join(","))}
 p.set("lang",lang);
 return base+"/feed?"+p.toString();
}
export function useStream(me:Me,query:FeedQuery,clock=false) {
 const ctx=scope(me), qc=useQueryClient(), lang=useLocale(), path=feedPath(query,lang);
 const read=useQuery({queryKey:[...key(ctx),path],queryFn:async({signal})=>noticeFeedPage.parse(await api(path,{headers:hdr(ctx),passive:true,signal})),gcTime:0,retry:false,refetchOnWindowFocus:false,placeholderData:prev=>prev});
 // P1-№13: the bell is the counter that may refresh quietly in an unfocused window — then only its own read; the
 // notifications page (same key prefix) is re-read together with it only in an active window.
 useLiveRefresh(clock&&!(read.error instanceof ApiError && [401,403,409].includes(read.error.status)),WORKFLOW_REFRESH_MS,()=>windowActive()?qc.refetchQueries({queryKey:key(ctx),type:"active"},{cancelRefetch:false,throwOnError:true}):read.refetch({cancelRefetch:false,throwOnError:true}),{background:true});
 return read;
}
export function useNoticeActions(me:Me) {
 const ctx=scope(me), qc=useQueryClient(), navigate=useNavigate(),active=useRef(true),lock=useRef(false);
 const [busy,B]=useState(false),[failed,F]=useState<"openError"|"targetUnavailable"|null>(null);
 useEffect(()=>{active.current=true;return()=>{active.current=false}},[]);
 async function run(request:()=>Promise<unknown>,to?:string){
 if(lock.current)return;lock.current=true;B(true);F(null);
 try{await request();
 // A toast can outlive its bell when the page changes. Open the exact destination
 // for the same logged-in person, even after that bell instance has unmounted.
 if(!active.current){const current=qc.getQueryData<Me>(meKey);if(!to||!current||scope(current)!==ctx)return;}
 if(to)void navigate(destinationFor(me.user.role,to));
 await qc.invalidateQueries({queryKey:key(ctx)});return true;
 }catch(e){if(active.current){F(to&&e instanceof ApiError&&[403,404].includes(e.status)?"targetUnavailable":"openError");void qc.invalidateQueries({queryKey:key(ctx)})}}finally{lock.current=false;if(active.current)B(false)}
 }
 /** «Открыть» отмечает уведомление прочитанным и ведёт к объекту; без `id` — «Прочитать все». */
 const mark=(id?:string,to?:string)=>run(()=>api(base+(id?"/"+id+"/read":"/read-all"),{method:"POST",headers:hdr(ctx)}),to);
 /** «Отметить как прочитанное / непрочитанное» прототипа. */
 const toggle=(id:string,read:boolean)=>run(()=>api(base+"/"+id+"/read",{method:"PUT",json:{read},headers:hdr(ctx)}));
 return {mark,toggle,busy,failed};
}
export function useSettings(me:Me) {
 const ctx=scope(me),qc=useQueryClient(),k=["notice-prefs",ctx],lock=useRef(false);
 const [busy,B]=useState(false),[error,E]=useState<"changed"|"error"|null>(null);
 const read=useQuery({queryKey:k,queryFn:async({signal})=>noticeSettings.parse(await api(base+"/settings",{headers:hdr(ctx),passive:true,signal})),refetchOnWindowFocus:false,gcTime:0,retry:false});
 /** Сохраняет изменённые категории по одной, каждая — со своей версией; при конфликте перечитывает настройки. */
 async function save(changes:readonly {category:NoticeCategory;inApp:boolean;email:boolean;version:number}[]){
 if(lock.current||window.matchMedia("(max-width: 768px)").matches)return false;lock.current=true;B(true);E(null);
 try{for(const c of changes){const result=noticeSettings.parse(await api(base+"/settings/"+c.category,{method:"PUT",json:{inApp:c.inApp,email:c.email,expectedVersion:c.version},headers:hdr(ctx)}));qc.setQueryData(k,result)}return true}
 catch(e){E(e instanceof ApiError&&e.status===409?"changed":"error");await read.refetch();return false}finally{lock.current=false;B(false)}
 }
 return {read,busy,error,save,clearError:()=>E(null)};
}
