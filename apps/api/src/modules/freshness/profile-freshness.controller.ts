import { profileFreshnessConfirmSchema,profileFreshnessHistoryQuerySchema } from '@imbc/contracts';
import { Body,Controller,Get,Post,Query,Req } from '@nestjs/common';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import { ProblemException } from '../../common/problem.js';
import { Auth,Can } from '../auth/guards.js';
import type { AuthContext } from '../auth/auth.types.js';
import { ProfileFreshnessService } from './profile-freshness.service.js';
@Controller('v1/profiles/own/freshness')
export class ProfileFreshnessController {
 constructor(private readonly freshness:ProfileFreshnessService){}
 @Get() @Can('profile.read') read(@Auth() a:AuthContext,@Req() r:Request){return this.freshness.read(a.user,auditIp(r));}
 @Get('history') @Can('profile.read') history(@Auth() a:AuthContext,@Query() query:unknown,@Req() r:Request){
  const parsed=profileFreshnessHistoryQuerySchema.safeParse(query);if(!parsed.success) throw new ProblemException(400,'validation_error','Неверные поля истории.');
  return this.freshness.history(a.user,parsed.data,auditIp(r));
 }
 @Post('confirm') @Can('profile.edit') confirm(@Auth() a:AuthContext,@Body() body:unknown,@Req() r:Request){
  const parsed=profileFreshnessConfirmSchema.safeParse(body);if(!parsed.success) throw new ProblemException(400,'validation_error','Неверные поля подтверждения.');
  return this.freshness.confirm(a.user,parsed.data,auditIp(r));
 }
}
