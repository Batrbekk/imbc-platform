import {Body,Controller,Get,Headers,HttpCode,Inject,Param,Post,Put,Query,Req} from '@nestjs/common';
import type {Request} from 'express';
import {sql} from 'drizzle-orm';
import {catalogDownloadContext,noticeFeedPage,noticeFeedQuery,noticePage,noticeReadWrite,noticeSettings,noticePrefWrite,noticeCategories,LOCALES} from '@imbc/contracts';
import {z} from 'zod';
import {ENV,type Env} from '../../config/env.js';
import type {Database} from '../../database/database.module.js';
import {parseOrThrow,ProblemException} from '../../common/problem.js';
import {Auth} from '../auth/guards.js';
import type {AuthContext} from '../auth/auth.types.js';
import {SessionService} from '../auth/session.service.js';
const listQuery=z.strictObject({limit:z.coerce.number().int().min(1).max(100).default(20),offset:z.coerce.number().int().min(0).max(2000000).default(0)});
const denied=()=>new ProblemException(403,'notice_denied','Недоступно');
@Controller('v1/notifications')
export class PortalNoticesController {
 constructor(private readonly sessions:SessionService,@Inject(ENV) private readonly env:Env){}
 private async scoped<T>(req:Request,a:AuthContext,ctx:string|undefined,fn:(tx:Database,token:string)=>Promise<T>){
  if(ctx!==catalogDownloadContext(a.user))throw new ProblemException(409,'notice_context_changed','Сменился сеанс');
  const token:unknown=req.cookies?.[this.env.SESSION_COOKIE_NAME];if(typeof token!=='string')throw denied();
  const result=await this.sessions.withCurrentSession(token,a,async(current,tx,live)=>{
   if(!live()||!current.mfaPassed||!current.responsibilityAccepted||ctx!==catalogDownloadContext(current.user)||req.aborted)throw denied();
   const v=await fn(tx,token);if(!live())throw denied();return v;
  });if(result===null)throw denied();return result;
 }
 @Get() list(@Req() req:Request,@Auth() a:AuthContext,@Headers('x-imbc-notice-context') ctx:string|undefined,@Query() raw:unknown){
  return this.scoped(req,a,ctx,async(tx,token)=>{const q=parseOrThrow(listQuery,raw);const v=(await tx.execute(sql`select public.portal_notice_page(${a.user.id},${a.user.organizationId},${a.sessionId},${token},${q.limit},${q.offset}) value`)).rows[0]?.value;if(!v)throw denied();return noticePage.parse(v)});
 }
 /** Portal page and bell of the approved design: context of each notice, tabs, unread, period, sort, search (0094). */
 @Get('feed') feed(@Req() req:Request,@Auth() a:AuthContext,@Headers('x-imbc-notice-context') ctx:string|undefined,@Query() raw:unknown){
  return this.scoped(req,a,ctx,async(tx,token)=>{const q=parseOrThrow(noticeFeedQuery,raw);const lang=q.lang??((LOCALES as readonly string[]).includes(a.user.locale)?a.user.locale:'kk');
   const list=(v:string[]|undefined)=>v===undefined?null:`{${v.join(',')}}`;
   const v=(await tx.execute(sql`select public.portal_notice_feed(${a.user.id},${a.user.organizationId},${a.sessionId},${token},${q.limit},${q.offset},${list(q.events)}::text[],${q.unread??false},${q.from??null}::date,${q.to??null}::date,${q.sort},${q.q??null},${list(q.qEvents)}::text[],${lang}) value`)).rows[0]?.value;
   if(!v)throw denied();return noticeFeedPage.parse(v)});
 }
 @Put(':id/read') @HttpCode(200) toggle(@Req() req:Request,@Auth() a:AuthContext,@Headers('x-imbc-notice-context') ctx:string|undefined,@Param('id') id:string,@Body() raw:unknown){
  const wanted=parseOrThrow(z.uuid(),id),b=parseOrThrow(noticeReadWrite,raw);
  return this.scoped(req,a,ctx,async(tx,token)=>{const r=await tx.execute(sql`select public.portal_notice_set_read(${a.user.id},${a.user.organizationId},${a.sessionId},${token},${wanted}::uuid,${b.read}) ok`);if(r.rows[0]?.ok!==true)throw new ProblemException(404,'notice_missing','Уведомление не найдено');return {ok:true}});
 }
 @Post('read-all') @HttpCode(200) all(@Req() req:Request,@Auth() a:AuthContext,@Headers('x-imbc-notice-context') ctx:string|undefined){return this.mark(req,a,ctx,null)}
 @Post(':id/read') @HttpCode(200) one(@Req() req:Request,@Auth() a:AuthContext,@Headers('x-imbc-notice-context') ctx:string|undefined,@Param('id') id:string){return this.mark(req,a,ctx,parseOrThrow(z.uuid(),id))}
 private mark(req:Request,a:AuthContext,ctx:string|undefined,id:string|null){return this.scoped(req,a,ctx,async(tx,token)=>{const r=await tx.execute(sql`select public.portal_notice_mark(${a.user.id},${a.user.organizationId},${a.sessionId},${token},${id}::uuid,${id===null}) ok`);if(r.rows[0]?.ok!==true)throw new ProblemException(404,'notice_missing','Уведомление не найдено');return {ok:true}})}
 @Get('settings') prefs(@Req() req:Request,@Auth() a:AuthContext,@Headers('x-imbc-notice-context') ctx:string|undefined){return this.settings(req,a,ctx,null,null)}
 @Put('settings/:category') update(@Req() req:Request,@Auth() a:AuthContext,@Headers('x-imbc-notice-context') ctx:string|undefined,@Param('category') c:string,@Body() raw:unknown){return this.settings(req,a,ctx,parseOrThrow(z.enum(noticeCategories),c),parseOrThrow(noticePrefWrite,raw))}
 private settings(req:Request,a:AuthContext,ctx:string|undefined,c:string|null,b:z.infer<typeof noticePrefWrite>|null){return this.scoped(req,a,ctx,async(tx,token)=>{const v=(await tx.execute(sql`select public.portal_notice_settings(${a.user.id},${a.user.organizationId},${a.sessionId},${token},${c},${b?.inApp??null},${b?.email??null},${b?.expectedVersion??null}) value`)).rows[0]?.value;if(!v)throw denied();if(z.object({conflict:z.literal(true)}).safeParse(v).success)throw new ProblemException(409,'notice_settings_changed','Настройки изменились');return noticeSettings.parse(v)})}
}
