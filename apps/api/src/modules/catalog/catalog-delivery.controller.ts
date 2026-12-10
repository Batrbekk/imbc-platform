import {Controller,Get,Post,Delete,Header,Inject,Param,Query,Body,Headers,Req,Res,StreamableFile} from '@nestjs/common';
import {Readable} from 'node:stream';
import {ApiBearerAuth,ApiOperation,ApiParam,ApiTags} from '@nestjs/swagger';
import {
 CATALOG_DOWNLOAD_CONTEXT_HEADER,catalogFilterSchema,fileContentQuerySchema,PULL_ADMIN_DETAILS_HEADER,PULL_ADMIN_SESSION_HEADER,pullAdminDetailsSchema,pullAdminIssueInputSchema,
 pullAdminIssuedSchema,pullAdminListSchema,pullAdminRevokedSchema,pullAdminSessionScopeSchema,
} from '@imbc/contracts';
import {z} from 'zod';
import type {Request,Response} from 'express';
import {Auth,Can,Public} from '../auth/guards.js';
import type {AuthContext} from '../auth/auth.types.js';
import {parseOrThrow,ProblemException} from '../../common/problem.js';
import {ENV,type Env} from '../../config/env.js';
import type {Database} from '../../database/database.module.js';
import {adminSessionScope} from '../auth/admin-session-scope.js';
import {SessionService} from '../auth/session.service.js';
import {auditIp} from '../../common/audit-ip.js';
import {AuditService} from '../../common/audit.service.js';
import {contentDisposition} from '../files/files.controller.js';
import {CatalogDeliveryService} from './catalog-delivery.service.js';
import {CatalogPullService} from './catalog-pull.service.js';
import {requireCatalogContext} from './catalog-context.js';
import {PULL_BEARER_SCHEME,pullCommonProblems,pullCompanyResponse,pullFileProblems,pullFileResponse,
 pullNotFound,pullPageResponse,pullSearchQuery,pullVersionQuery} from './catalog-pull.openapi.js';
const exportInput=z.strictObject({format:z.enum(['csv','xlsx']),filters:catalogFilterSchema});
function pullResponse<T>(schema:z.ZodType<T>,value:unknown):T {
 // Avoid retaining diagnostic data from a source that may contain a credential.
 const parsed=schema.safeParse(value);
 if(!parsed.success)throw new Error('Pull API response does not match its contract');
 return parsed.data;
}
@Controller('v1/catalog')
export class CatalogDeliveryController{
 constructor(private readonly delivery:CatalogDeliveryService){}
 @Get('companies/:profileId/pdf') @Can('catalog.search')
 async pdf(@Auth()auth:AuthContext,@Param('profileId')id:string,@Req()req:Request,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER)expected?:string){
  requireCatalogContext(auth,expected);const f=await this.delivery.pdf(auth.user,parseOrThrow(z.uuid(),id),req.method==='HEAD');
  return new StreamableFile(f.body,{type:f.mediaType,length:f.body.length,disposition:contentDisposition(f.filename)});}
 @Post('exports/preview') @Can('catalog.export')
 preview(@Auth()auth:AuthContext,@Body()input:unknown,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER)expected?:string){
  // OPR-14, GEN-08: the export dialog's counts belong to the identity the page was rendered for, as the export does.
  requireCatalogContext(auth,expected);const f=parseOrThrow(catalogFilterSchema,input);return this.delivery.preview(auth.user,f);}
 @Post('exports') @Can('catalog.export')
 async export(@Auth()auth:AuthContext,@Body()input:unknown,@Req()req:Request,@Res({passthrough:true})res:Response,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER)expected?:string){
  requireCatalogContext(auth,expected);
  const f=parseOrThrow(exportInput,input),abort=new AbortController(),aborted=()=>abort.abort();req.once('aborted',aborted);res.once('close',aborted);
  try{const language=req.acceptsLanguages('kk','ru','en');
   const lang=/^(kk|ru|en)(?:[-,;]|$)/i.test(req.header('Accept-Language')??'') && (language==='kk'||language==='ru'||language==='en') ? language : undefined;
   const out=await this.delivery.export(auth.user,f.filters,f.format,abort.signal,lang);const cleanup=()=>{req.removeListener('aborted',aborted);res.removeListener('close',aborted);};out.stream.once('end',cleanup);out.stream.once('close',cleanup);
   res.setHeader('X-Export-Contract-Version',String(out.contractVersion));res.setHeader('X-Export-Row-Count',String(out.rowCount));res.setHeader('X-Export-Snapshot-Time',out.snapshotTime);
   return new StreamableFile(out.stream,{type:out.mediaType,length:out.byteSize,disposition:contentDisposition(out.filename)});
  }catch(error){req.removeListener('aborted',aborted);res.removeListener('close',aborted);throw error;}
 }

}
@Controller('v1/admin/pull-api')
export class CatalogPullAdminController{
 constructor(private readonly pull:CatalogPullService,private readonly sessions:SessionService,
   @Inject(ENV) private readonly env:Env,private readonly audit:AuditService){}
 private async current<T>(auth:AuthContext,req:Request,run:(tx:Database,live:()=>boolean)=>Promise<T>):Promise<T>{
  const expected=parseOrThrow(pullAdminSessionScopeSchema,req.header(PULL_ADMIN_SESSION_HEADER));
  const changed=()=>new ProblemException(401,'pull_api_session_changed','Сеанс изменился. Войдите снова.');
  const admissible=(value:AuthContext)=>value.sessionId===auth.sessionId && value.user.id===auth.user.id &&
    value.user.organizationId===auth.user.organizationId && value.user.role==='administrator' &&
    value.user.organizationType==='imbc' && value.mfaPassed && value.responsibilityAccepted;
  if(!admissible(auth)||adminSessionScope(auth.sessionId)!==expected)throw changed();
  const cookie:unknown=req.cookies?.[this.env.SESSION_COOKIE_NAME];
  let result:T|null;
  try{result=await this.sessions.withCurrentSession(typeof cookie==='string'?cookie:undefined,auth,async (session,tx,live)=>{
   if(!admissible(session)||!live()||req.aborted)throw changed();
   const result=await run(tx,live);
   if(!live())throw changed();
   return result;
  });}catch(error){
   // withCurrentSession has unwound its transaction. A denied persisted policy must survive that rollback.
   // SessionGuard refusals never enter this controller, so each denied request has exactly one audit entry.
   if(error instanceof ProblemException&&error.getStatus()===403)await this.audit.record({
    userId:auth.user.id,organizationId:auth.user.organizationId,action:'pull_api.manage',objectType:'route',
    objectId:req.method==='DELETE'?'/v1/admin/pull-api/:organizationId/:id':'/v1/admin/pull-api/:organizationId',
    outcome:'denied',ip:auditIp(req),
   }).catch(()=>undefined);
   throw error;
  }
  if(result===null)throw changed();
  return result;
 }
 @Get(':organizationId') @Can('pull_api.manage')
 @Header('Vary',PULL_ADMIN_DETAILS_HEADER)
 list(@Auth()auth:AuthContext,@Param('organizationId')org:string,@Req()req:Request){
  const organizationId=parseOrThrow(z.uuid(),org);
  if(req.header(PULL_ADMIN_DETAILS_HEADER)==='2')return this.current(auth,req,async tx=>pullResponse(pullAdminDetailsSchema,{
   organizationId,sessionScope:adminSessionScope(auth.sessionId),credentials:await this.pull.list(auth.user,organizationId,tx,true),
  }));
  return this.current(auth,req,async tx=>pullResponse(pullAdminListSchema,{
   organizationId,sessionScope:adminSessionScope(auth.sessionId),credentials:await this.pull.list(auth.user,organizationId,tx),
  }));
 }
 @Post(':organizationId') @Can('pull_api.manage')
 async issue(@Auth()auth:AuthContext,@Param('organizationId')org:string,@Body()input:unknown,@Req()req:Request,@Res()res:Response){
  const organizationId=parseOrThrow(z.uuid(),org);
  const {expiresAt,purpose}=parseOrThrow(pullAdminIssueInputSchema,input);
  // A credential may be disclosed only after its write transaction commits.
  const issued=await this.current(auth,req,async tx=>pullResponse(pullAdminIssuedSchema,{
   ...await this.pull.issue(auth.user,organizationId,expiresAt??null,tx,purpose,auditIp(req)),organizationId,sessionScope:adminSessionScope(auth.sessionId),
  }));
  try{
   await this.current(auth,req,async (tx,live)=>{
    await this.pull.confirmIssued(auth.user,organizationId,{id:issued.id,keyPrefix:issued.keyPrefix},tx);
    if(req.aborted||res.destroyed||!live())throw new ProblemException(409,'pull_api_issuance_unconfirmed','Проверьте список ключей.');
    // Hold session, current policy, target and credential until the response is committed to the socket.
    res.setHeader('Cache-Control','private, no-store');
    res.status(201).json(issued);
    return true;
   });
  }catch(error){
   if(!res.headersSent)throw error;
  }
 }
 @Delete(':organizationId/:id') @Can('pull_api.manage')
 revoke(@Auth()auth:AuthContext,@Param('organizationId')org:string,@Param('id')id:string,@Req()req:Request){
  const organizationId=parseOrThrow(z.uuid(),org),credentialId=parseOrThrow(z.uuid(),id);
  return this.current(auth,req,async tx=>{
   const result=pullResponse(pullAdminRevokedSchema,{
    ...await this.pull.revoke(auth.user,organizationId,credentialId,tx,auditIp(req)),organizationId,sessionScope:adminSessionScope(auth.sessionId),
   });
   if(result.id!==credentialId)throw new Error('Revoked pull API response does not match its scope');
   return result;
  });
 }
}
/** Authentication is solely the organisation API credential, checked on every request under policy/credential locks. */
@Controller('v1/pull/catalog') @Public()
@ApiTags('Operator Pull API') @ApiBearerAuth(PULL_BEARER_SCHEME) @pullCommonProblems()
export class CatalogPullController{
 constructor(private readonly pull:CatalogPullService){}
 @Get()
 @ApiOperation({summary:'Search verified companies visible to the operator',description:'Filters are ANDed across fields. Minimum headcount cannot exceed maximum; verifiedFrom cannot be later than verifiedTo.'})
 @pullSearchQuery() @pullPageResponse()
 search(@Headers('authorization')authorization:string|undefined,@Query()q:Record<string,unknown>,@Req()req:Request){return this.pull.search(authorization,parseOrThrow(catalogFilterSchema,q),auditIp(req));}
 @Get('files/:id/content')
 @ApiOperation({summary:'Download an authorized file version'})
 @ApiParam({name:'id',schema:{type:'string',format:'uuid'},description:'File identifier returned by a company-card response.'})
 @pullVersionQuery() @pullFileResponse() @pullFileProblems()
 async file(@Headers('authorization')authorization:string|undefined,@Param('id')id:string,@Query()q:Record<string,unknown>,@Req()req:Request){
  const {version}=parseOrThrow(fileContentQuerySchema,q),abort=new AbortController(),aborted=()=>abort.abort();req.once('aborted',aborted);req.res?.once('close',aborted);
  let f;try{f=await this.pull.file(authorization,parseOrThrow(z.uuid(),id),version??null,req.method==='HEAD',abort.signal,auditIp(req));}finally{req.removeListener('aborted',aborted);req.res?.removeListener('close',aborted);}
  return new StreamableFile(f.stream??Readable.from([]),{type:f.mediaType,length:f.byteSize,disposition:contentDisposition(f.originalName)});
 }
 @Get(':id')
 @ApiOperation({summary:'Read a verified company card'})
 @ApiParam({name:'id',schema:{type:'string',format:'uuid'},description:'Company profile identifier.'})
 @pullCompanyResponse() @pullNotFound('Company is missing or not visible to this operator.')
 company(@Headers('authorization')authorization:string|undefined,@Param('id')id:string,@Req()req:Request){return this.pull.company(authorization,parseOrThrow(z.uuid(),id),auditIp(req));}
}
