import {Controller,Get,Put,Post,Body,Param,Query,Req,Headers} from '@nestjs/common';
import type {Request} from 'express';import {Auth,Can} from '../auth/guards.js';import type {AuthContext} from '../auth/auth.types.js';import {auditIp} from '../../common/audit-ip.js';import {OperatorCooperationService} from './operator-cooperation.service.js';
@Controller('v1/profiles/:profileId/operator-cooperation')export class OperatorCooperationController{
 constructor(private readonly cooperation:OperatorCooperationService){}
 @Get()@Can('operator_marks.write')read(@Auth()a:AuthContext,@Param('profileId')p:string,@Req()r:Request){return this.cooperation.own(a.user,p,auditIp(r));}
 @Put()@Can('operator_marks.write')request(@Auth()a:AuthContext,@Param('profileId')p:string,@Body()b:unknown,@Headers('idempotency-key')k:unknown,@Req()r:Request){return this.cooperation.request(a.user,p,b,k,auditIp(r));}}
@Controller('v1/profiles/:profileId/operator-cooperation-reviews')export class OperatorCooperationReviewsController{
 constructor(private readonly cooperation:OperatorCooperationService){}
 @Get()@Can('works_with.read_who')list(@Auth()a:AuthContext,@Param('profileId')p:string,@Query()q:unknown,@Req()r:Request){return this.cooperation.list(a.user,p,q,auditIp(r));}
 @Get(':markId')@Can('works_with.read_who')read(@Auth()a:AuthContext,@Param('profileId')p:string,@Param('markId')id:string,@Req()r:Request){return this.cooperation.read(a.user,p,id,auditIp(r));}
 @Get(':markId/history')@Can('works_with.read_who')history(@Auth()a:AuthContext,@Param('profileId')p:string,@Param('markId')id:string,@Query()q:unknown,@Req()r:Request){return this.cooperation.history(a.user,p,id,q,auditIp(r));}
 @Post(':markId/decision')@Can('works_with.validate')decide(@Auth()a:AuthContext,@Param('profileId')p:string,@Param('markId')id:string,@Body()b:unknown,@Headers('idempotency-key')k:unknown,@Req()r:Request){return this.cooperation.decide(a.user,p,id,b,k,auditIp(r));}}
