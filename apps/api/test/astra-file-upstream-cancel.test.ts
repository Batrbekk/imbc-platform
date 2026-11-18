import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { createHash } from 'node:crypto';
import { expect,it } from 'vitest';
import { createS3Client,S3ObjectStorage } from '../src/modules/files/object-storage.js';
import { FileReadBudget,verifyStoredContent } from '../src/modules/files/file-content.js';
it('Astra: abort before S3 headers cancels real pending IO before reusing the read slot',async()=>{
 const sockets=new Set<Socket>();let arrived=0;let notify:()=>void=()=>{};
 const server=createServer((_req,_res)=>{arrived++;notify()});server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s))});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const port=(server.address() as {port:number}).port;
 const s3=createS3Client({endpoint:`http://127.0.0.1:${port}`,region:'local-test',accessKeyId:'synthetic',secretAccessKey:'synthetic'}, {connectionTimeout:1000,socketTimeout:5000,requestTimeout:5000});
 const storage=new S3ObjectStorage(s3);const budget=new FileReadBudget(1,1,1);
 try {
  for(let n=1;n<=3;n++){
   const release=budget.acquire('actor',1), controller=new AbortController();
   const entered=new Promise<void>(r=>{notify=r});
   const result=verifyStoredContent(storage,'synthetic','fixture',{byteSize:1,checksum:createHash('sha256').update('x').digest('hex')},true,{signal:controller.signal});
   await entered;controller.abort();await expect(result).rejects.toMatchObject({reason:'ClientAborted'});release();
  }
  await new Promise(r=>setTimeout(r,30));
  expect(arrived).toBe(3);
  expect(sockets.size,'three aborted storage requests must not survive a one-slot capacity budget').toBe(0);
 } finally {s3.destroy();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()))}
},10000);
