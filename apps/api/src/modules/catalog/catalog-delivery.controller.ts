import {Controller,Get,Post,Delete,Param,Query,Body,Headers,Req,Res,StreamableFile} from '@nestjs/common';
import {Readable} from 'node:stream';
import {CATALOG_DOWNLOAD_CONTEXT_HEADER,catalogDownloadContext,catalogFilterSchema,fileContentQuerySchema} from '@imbc/contracts';
import {z} from 'zod';
import type {Request,Response} from 'express';
import {Auth,Can,Public} from '../auth/guards.js';
import type {AuthContext} from '../auth/auth.types.js';
import {parseOrThrow,ProblemException} from '../../common/problem.js';
import {contentDisposition} from '../files/files.controller.js';
import {CatalogDeliveryService} from './catalog-delivery.service.js';
import {CatalogPullService} from './catalog-pull.service.js';
const exportInput=z.strictObject({format:z.enum(['csv','xlsx']),filters:catalogFilterSchema});
// Existing API callers remain compatible. The browser binds every download to the account and role it displayed.
const requireDownloadContext=(auth:AuthContext,expected:string|undefined)=>{
 if(expected!==undefined&&expected!==catalogDownloadContext(auth.user))
  throw new ProblemException(409,'catalog_context_changed','Учётная запись изменилась. Откройте страницу заново.');
};
@Controller('v1/catalog')
export class CatalogDeliveryController{
 constructor(private readonly delivery:CatalogDeliveryService){}
 @Get('companies/:profileId/pdf') @Can('catalog.search')
 async pdf(@Auth()auth:AuthContext,@Param('profileId')id:string,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER)expected?:string){
  requireDownloadContext(auth,expected);const f=await this.delivery.pdf(auth.user,parseOrThrow(z.uuid(),id));
  return new StreamableFile(f.body,{type:f.mediaType,length:f.body.length,disposition:contentDisposition(f.filename)});}
 @Post('exports/preview') @Can('catalog.export')
 preview(@Auth()auth:AuthContext,@Body()input:unknown){const f=parseOrThrow(catalogFilterSchema,input);return this.delivery.preview(auth.user,f);}
 @Post('exports') @Can('catalog.export')
 async export(@Auth()auth:AuthContext,@Body()input:unknown,@Req()req:Request,@Res({passthrough:true})res:Response,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER)expected?:string){
  requireDownloadContext(auth,expected);
  const f=parseOrThrow(exportInput,input),abort=new AbortController(),aborted=()=>abort.abort();req.once('aborted',aborted);res.once('close',aborted);
  try{const out=await this.delivery.export(auth.user,f.filters,f.format,abort.signal);const cleanup=()=>{req.removeListener('aborted',aborted);res.removeListener('close',aborted);};out.stream.once('end',cleanup);out.stream.once('close',cleanup);
   res.setHeader('X-Export-Contract-Version',String(out.contractVersion));res.setHeader('X-Export-Row-Count',String(out.rowCount));res.setHeader('X-Export-Snapshot-Time',out.snapshotTime);
   return new StreamableFile(out.stream,{type:out.mediaType,length:out.byteSize,disposition:contentDisposition(out.filename)});
  }catch(error){req.removeListener('aborted',aborted);res.removeListener('close',aborted);throw error;}
 }

}
@Controller('v1/admin/pull-api')
export class CatalogPullAdminController{
 constructor(private readonly pull:CatalogPullService){}
 @Get(':organizationId') @Can('pull_api.manage') list(@Auth()auth:AuthContext,@Param('organizationId')org:string){return this.pull.list(auth.user,parseOrThrow(z.uuid(),org));}
 @Post(':organizationId') @Can('pull_api.manage') issue(@Auth()auth:AuthContext,@Param('organizationId')org:string,@Body()input:unknown){
  const data=parseOrThrow(z.strictObject({expiresAt:z.iso.datetime().nullable().optional()}),input);return this.pull.issue(auth.user,parseOrThrow(z.uuid(),org),data.expiresAt??null);}
 @Delete(':organizationId/:id') @Can('pull_api.manage') revoke(@Auth()auth:AuthContext,@Param('organizationId')org:string,@Param('id')id:string){return this.pull.revoke(auth.user,parseOrThrow(z.uuid(),org),parseOrThrow(z.uuid(),id));}
}
/** Authentication is solely the organisation API credential, checked on every request under policy/credential locks. */
@Controller('v1/pull/catalog') @Public()
export class CatalogPullController{
 constructor(private readonly pull:CatalogPullService){}
 @Get() search(@Headers('authorization')authorization:string|undefined,@Query()q:Record<string,unknown>){return this.pull.search(authorization,parseOrThrow(catalogFilterSchema,q));}
 @Get('files/:id/content') async file(@Headers('authorization')authorization:string|undefined,@Param('id')id:string,@Query()q:Record<string,unknown>,@Req()req:Request){
  const {version}=parseOrThrow(fileContentQuerySchema,q),abort=new AbortController(),aborted=()=>abort.abort();req.once('aborted',aborted);req.res?.once('close',aborted);
  let f;try{f=await this.pull.file(authorization,parseOrThrow(z.uuid(),id),version??null,req.method==='HEAD',abort.signal);}finally{req.removeListener('aborted',aborted);req.res?.removeListener('close',aborted);}
  return new StreamableFile(f.stream??Readable.from([]),{type:f.mediaType,length:f.byteSize,disposition:contentDisposition(f.originalName)});
 }
 @Get(':id') company(@Headers('authorization')authorization:string|undefined,@Param('id')id:string){return this.pull.company(authorization,parseOrThrow(z.uuid(),id));}
}
