import {catalogDownloadContext,destinationFor,noticePage,noticeSettings,type NoticeCategory} from "@imbc/contracts";
import {useQuery,useQueryClient} from "@tanstack/react-query";
import {useEffect,useRef,useState} from "react";
import {useNavigate} from "react-router";
import {api,ApiError} from "@/lib/api";
import {WORKFLOW_REFRESH_MS,useLiveRefresh} from "@/lib/live-refresh";
import type {Me} from "@/lib/session";
export const scope=(me:Me)=>catalogDownloadContext(me.user);
const base="/v1/notifications";
const hdr=(ctx:string)=>({"x-imbc-notice-context":ctx});
export const key=(ctx:string)=>["personal-notices",ctx] as const;
export function useStream(me:Me,limit:number,offset:number,clock=false) {
 const ctx=scope(me), qc=useQueryClient();
 const read=useQuery({queryKey:[...key(ctx),limit,offset],queryFn:async({signal})=>noticePage.parse(await api(base+"?limit="+limit+"&offset="+offset,{headers:hdr(ctx),passive:true,signal})),gcTime:0,retry:false,refetchOnWindowFocus:false});
 useLiveRefresh(clock&&!(read.error instanceof ApiError && [401,403,409].includes(read.error.status)),WORKFLOW_REFRESH_MS,()=>qc.refetchQueries({queryKey:key(ctx),type:"active"},{cancelRefetch:false,throwOnError:true}));
 return read;
}
export function useNoticeActions(me:Me) {
 const ctx=scope(me), qc=useQueryClient(), navigate=useNavigate(),active=useRef(true),lock=useRef(false);
 const [busy,B]=useState(false),[failed,F]=useState(false);
 useEffect(()=>{active.current=true;return()=>{active.current=false}},[]);
 async function mark(id?:string,to?:string){
 if(lock.current)return;lock.current=true;B(true);F(false);
 try{await api(base+(id?"/"+id+"/read":"/read-all"),{method:"POST",headers:hdr(ctx)});if(!active.current)return;
 if(to)void navigate(destinationFor(me.user.role,to));
 await qc.invalidateQueries({queryKey:key(ctx)});return true;
 }catch{if(active.current){F(true);void qc.invalidateQueries({queryKey:key(ctx)})}}finally{lock.current=false;if(active.current)B(false)}
 }
 return {mark,busy,failed};
}
export function useSettings(me:Me) {
 const ctx=scope(me),qc=useQueryClient(),k=["notice-prefs",ctx],lock=useRef(false);
 const [busy,B]=useState(false),[error,E]=useState<"changed"|"error"|null>(null);
 const read=useQuery({queryKey:k,queryFn:async({signal})=>noticeSettings.parse(await api(base+"/settings",{headers:hdr(ctx),passive:true,signal})),refetchOnWindowFocus:false,gcTime:0,retry:false});
 async function save(category:NoticeCategory,inApp:boolean,email:boolean,expectedVersion:number){
 if(lock.current||window.matchMedia("(max-width: 768px)").matches)return;lock.current=true;B(true);E(null);
 try{const result=noticeSettings.parse(await api(base+"/settings/"+category,{method:"PUT",json:{inApp,email,expectedVersion},headers:hdr(ctx)}));qc.setQueryData(k,result)}
 catch(e){E(e instanceof ApiError&&e.status===409?"changed":"error");await read.refetch()}finally{lock.current=false;B(false)}
 }
 return {read,busy,error,save};
}
