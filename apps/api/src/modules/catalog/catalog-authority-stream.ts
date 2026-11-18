import {Readable} from 'node:stream';
import type {PolicyAction,Scope} from '@imbc/contracts';
import type {Database} from '../../database/database.module.js';
import type {AuditService} from '../../common/audit.service.js';
import type {AuthUser} from '../auth/auth.types.js';
import type {PolicyEngine} from '../../common/policy.js';
import {catalogSnapshot} from './catalog-reader.js';
import {FileReadCapacity,PRIVATE_FILE_READ_BUDGET} from '../files/file-content.js';
import {ProblemException} from '../../common/problem.js';
/** The caller receives the stream while its read-only transaction retains current authority until end/close. */
export async function catalogAuthorityStream<T extends {body:Buffer}>(db:Database,audit:AuditService,actor:AuthUser,action:PolicyAction,route:string,
 produce:(tx:Database,auth:{scope:Scope;policy:PolicyEngine})=>Promise<T>,signal?:AbortSignal):Promise<Omit<T,'body'>&{stream:Readable;byteSize:number;settled:Promise<void>}>{
 let resolveReady!:(value:Omit<T,'body'>&{stream:Readable;byteSize:number})=>void,rejectReady!:(error:unknown)=>void,stream:Readable|undefined;
 const ready=new Promise<Omit<T,'body'>&{stream:Readable;byteSize:number}>((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
 const settled=catalogSnapshot(db,audit,actor,action,route,async(tx,auth)=>{
  const {body,...metadata}=await produce(tx,auth!);if(signal?.aborted)throw new ProblemException(503,'request_aborted','Запрос прерван.');
  const release=PRIVATE_FILE_READ_BUDGET.acquire(actor.id,body.length);stream=Readable.from([body]);
  try{await new Promise<void>((resolve,reject)=>{
   const abort=()=>stream!.destroy(new ProblemException(503,'request_aborted','Запрос прерван.'));
   const timeout=setTimeout(abort,120000);timeout.unref();
   const cleanup=()=>{clearTimeout(timeout);signal?.removeEventListener('abort',abort);};
   stream!.once('end',()=>{cleanup();resolve();});stream!.once('close',()=>{cleanup();stream!.readableEnded?resolve():reject(new ProblemException(503,'request_aborted','Запрос прерван.'));});stream!.once('error',error=>{cleanup();reject(error);});
   signal?.addEventListener('abort',abort,{once:true});
   resolveReady({...metadata,stream:stream!,byteSize:body.length} as Omit<T,'body'>&{stream:Readable;byteSize:number});
  });}finally{release();}
 }).then(()=>undefined).catch(error=>{if(error instanceof FileReadCapacity)throw new ProblemException(503,'busy','Слишком много одновременных выгрузок. Повторите запрос.');throw error;});
 // Observe background failures immediately; a response that has begun is terminated, never detached from its snapshot.
 void settled.catch(error=>{rejectReady(error);stream?.destroy(error instanceof Error?error:new Error('Export failed'));});
 return {...await ready,settled};
}
