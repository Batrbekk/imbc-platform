import {createServer,type ServerResponse} from 'node:http';
import type {Socket} from 'node:net';
import {Readable} from 'node:stream';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {describe,it,expect} from 'vitest';
import {createS3Client,S3ObjectStorage,ObjectStorageError,type ObjectStorage} from '../src/modules/files/object-storage.js';
import {FileReadBudget,FileReadCapacity,verifyStoredContent} from '../src/modules/files/file-content.js';
const expected={byteSize:1,checksum:createHash('sha256').update('x').digest('hex')};
const fixture=async(mode:string,requestTimeout=2000)=>{
 const sockets=new Set<Socket>(),active=new Set<ServerResponse>();let arrived=0,notify:()=>void=()=>{};
 const server=createServer((_req,res)=>{arrived++;notify();active.add(res);res.once('finish',()=>active.delete(res));res.once('close',()=>active.delete(res));if(mode==='headers'){res.writeHead(200,{'content-type':'application/octet-stream'});res.write('x')}else if(mode==='overflow'){res.writeHead(200);res.write('xy')}else if(mode==='fault'){res.writeHead(200,{'content-length':'10'});res.write('x');setTimeout(()=>res.destroy(),5)}else if(mode==='valid')res.end('x');else if(mode==='corrupt')res.end('z');else if(mode==='trailing')res.end('xy');else if(mode==='truncated')res.end('')});
 server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket))});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const port=(server.address()as{port:number}).port,s3=createS3Client({endpoint:`http://127.0.0.1:${port}`,region:'local-test',accessKeyId:'synthetic',secretAccessKey:'synthetic'},{connectionTimeout:1000,socketTimeout:2000,requestTimeout});
 return{storage:new S3ObjectStorage(s3),sockets,arrived:()=>arrived,entered:()=>new Promise<void>(resolve=>{notify=resolve}),drained:async()=>{await new Promise(resolve=>setTimeout(resolve,30));expect(active.size,'completed response sockets may be idle pooled connections, but no request IO remains').toBe(0)},settle:async()=>{await new Promise(resolve=>setTimeout(resolve,30));expect(sockets.size).toBe(0)},close:async()=>{s3.destroy();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()))}};
};
// Attach both handlers before any async wait. If the request settles first, arrival must fail
// promptly with a useful phase name, instead of waiting for a socket that will never arrive.
const watch = (result: Promise<Buffer | null>) => result.then(
  () => ({ outcome: 'resolved' } as const),
  (error: unknown) => ({ outcome: 'rejected', error } as const),
);
async function waitForArrival(entered: Promise<void>, settled: ReturnType<typeof watch>) {
  const timer = new AbortController();
  try {
    const first = await Promise.race([
      entered.then(() => 'arrived'),
      settled.then(() => 'settled before arrival'),
      delay(2000, 'arrival timed out', { signal: timer.signal }),
    ]);
    expect(first).toBe('arrived');
  } finally {
    timer.abort();
  }
}

describe('actual S3Client request/body cancellation and one-slot ownership',()=>{
 for(const collect of [true,false])for(const cancel of ['abort','timeout']as const)it((collect?'GET':'HEAD')+' three '+cancel+' before headers leaves no live SDK IO behind reused one-slot reservations',async()=>{
  const f=await fixture('never'),budget=new FileReadBudget(1,1,1);
  try {
    for (let n = 0; n < 3; n++) {
      const release = budget.acquire('actor', 1), controller = new AbortController(), entered = f.entered();
      try {
        const result = verifyStoredContent(f.storage, 'synthetic', 'fixture', expected, collect, {
          signal: controller.signal, timeoutMs: cancel === 'timeout' ? 300 : 1500,
        });
        const settled = watch(result);
        await waitForArrival(entered, settled);
        expect(() => budget.acquire('actor', 1)).toThrow(FileReadCapacity);
        if (cancel === 'abort') controller.abort();
        expect(await settled).toMatchObject({
          outcome: 'rejected', error: { reason: cancel === 'abort' ? 'ClientAborted' : 'TimeoutError' },
        });
      } finally {
        controller.abort();
        release();
      }
    }
    expect(f.arrived()).toBe(3);
    await f.settle();
    const again = budget.acquire('actor', 1);
    again();
  } finally {
    await f.close();
  }
 });
 for(const collect of [true,false])it((collect?'GET':'HEAD')+' body abort settles wrapper and actual response socket before reusable capacity',async()=>{
  const f = await fixture('headers'), budget = new FileReadBudget(1, 1, 1);
  try {
    const release = budget.acquire('actor', 1), controller = new AbortController(), entered = f.entered();
    try {
      const settled = watch(verifyStoredContent(f.storage, 'synthetic', 'fixture', expected, collect, {
        signal: controller.signal,
      }));
      await waitForArrival(entered, settled);
      await delay(10);
      controller.abort();
      expect(await settled).toMatchObject({ outcome: 'rejected', error: { reason: 'ClientAborted' } });
    } finally {
      controller.abort();
      release();
    }
    await f.settle();
    const again = budget.acquire('actor', 1);
    again();
  } finally {
    await f.close();
  }
 });
 for(const collect of [true,false])for(const mode of ['corrupt','trailing','truncated'])it((collect?'GET':'HEAD')+' '+mode+' actual SDK body rejects complete integrity failure with no active IO',async()=>{
  const f=await fixture(mode);try{await expect(verifyStoredContent(f.storage,'synthetic','fixture',expected,collect)).rejects.toMatchObject({name:'Error'});await f.drained()}finally{await f.close()}
 });
 for(const mode of ['overflow','fault'])it('active actualSDK '+mode+' response is closed before caller failure and slotreuse',async()=>{const f=await fixture(mode);try{await expect(verifyStoredContent(f.storage,'synthetic','fixture',expected,true)).rejects.toBeDefined();await f.settle();await f.drained()}finally{await f.close()}});
 it('actual SDK request timeout ends pending IO without a fabricated missing result',async()=>{const f=await fixture('never',25);try{await expect(verifyStoredContent(f.storage,'synthetic','fixture',expected,true,{timeoutMs:150})).rejects.toBeInstanceOf(ObjectStorageError);await f.settle()}finally{await f.close()}});
 it('already canceled read creates no actual SDK request',async()=>{const f=await fixture('never');try{const controller=new AbortController();controller.abort();await expect(verifyStoredContent(f.storage,'synthetic','fixture',expected,true,{signal:controller.signal})).rejects.toMatchObject({reason:'ClientAborted'});expect(f.arrived()).toBe(0);expect(f.sockets.size).toBe(0)}finally{await f.close()}});
 it('adapter ignoring signal cannot release/reuse a slot until its delayed getter has actually settled; late body is closed',async()=>{
  let delivered!:(stream:Readable)=>void,settled=false;const storage:ObjectStorage={get:()=>new Promise<Readable>(resolve=>{delivered=resolve}),put:async()=>{throw new Error('Unused fixture operation')},copy:async()=>{throw new Error('Unused fixture operation')},remove:async()=>{throw new Error('Unused fixture operation')}},budget=new FileReadBudget(1,1,1),release=budget.acquire('actor',1);
  const result=verifyStoredContent(storage,'synthetic','fixture',expected,true,{timeoutMs:10});result.then(()=>{settled=true},()=>{settled=true});await new Promise(resolve=>setTimeout(resolve,25));expect(settled).toBe(false);expect(()=>budget.acquire('actor',1)).toThrow(FileReadCapacity);
  const late=Readable.from('x');delivered(late);await expect(result).rejects.toMatchObject({reason:'TimeoutError'});expect(late.closed).toBe(true);release();const again=budget.acquire('actor',1);again();
 });
});
