import {Readable} from 'node:stream';
import {PRIVATE_FILE_READ_BUDGET,verifyStoredContent,StoredContentCorrupt} from '../files/file-content.js';
import {ObjectStorageError,type ObjectStorage} from '../files/object-storage.js';
import {ProblemException} from '../../common/problem.js';
/** Shared bounded whole-object byte/checksum guard also applies to generated exports and API credentials. */
export async function openCatalogObject(storage:ObjectStorage,bucket:string,key:string,expected:{byteSize:number;checksum:string},actorKey:string,signal?:AbortSignal){
 let release:(()=>void)|undefined;
 try{
  release=PRIVATE_FILE_READ_BUDGET.acquire(actorKey,expected.byteSize);
  const bytes=await verifyStoredContent(storage,bucket,key,expected,true,{signal});
  const stream=Readable.from([bytes!]),reservation=release;
  const deadline=setTimeout(()=>stream.destroy(),120000);deadline.unref();
  const done=()=>{clearTimeout(deadline);reservation();};stream.once('end',done);stream.once('close',done);stream.once('error',done);
  return stream;
 }catch(error){release?.();
  if(error instanceof StoredContentCorrupt)throw new ProblemException(409,'file_content_corrupt','Содержимое файла не соответствует версии.');
  if(error instanceof ObjectStorageError&&error.missing)throw new ProblemException(409,'file_content_unavailable','Содержимое файла недоступно.');
  throw new ProblemException(503,'storage_unavailable','Хранилище файлов недоступно.');
 }
}
