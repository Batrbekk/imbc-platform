import {auditQuerySchema,snapshotQuerySchema} from '@imbc/contracts';
import {Controller,Get,Query,Req} from '@nestjs/common';
import type {Request} from 'express';
import {Auth,Can} from '../auth/guards.js';
import type {AuthContext} from '../auth/auth.types.js';
import {ProblemException} from '../../common/problem.js';
import {auditIp} from '../../common/audit-ip.js';
import {ActivityAuditService} from './activity-audit.service.js';
@Controller('v1/audit')
export class ActivityAuditController {
 constructor(private readonly audit:ActivityAuditService){}
 @Get() @Can('audit.read') list(@Auth() a:AuthContext,@Query() q:unknown,@Req() r:Request){const parsed=auditQuerySchema.safeParse(q);if(!parsed.success)throw new ProblemException(400,'validation_error','Неверные фильтры журнала.');return this.audit.list(a.user,parsed.data,false,auditIp(r));}
 @Get('snapshots') @Can('audit.read') snapshots(@Auth() a:AuthContext,@Query() q:unknown,@Req() r:Request){const parsed=snapshotQuerySchema.safeParse(q);if(!parsed.success)throw new ProblemException(400,'validation_error','Неверные фильтры снимков.');return this.audit.snapshots(a.user,parsed.data,auditIp(r));}
}
@Controller('v1/lps/audit')
export class LpsAuditController {
 constructor(private readonly audit:ActivityAuditService){}
 @Get() @Can('lps.read') list(@Auth() a:AuthContext,@Query() q:unknown,@Req() r:Request){const parsed=auditQuerySchema.safeParse(q);if(!parsed.success)throw new ProblemException(400,'validation_error','Неверные фильтры журнала.');return this.audit.list(a.user,parsed.data,true,auditIp(r));}
}
