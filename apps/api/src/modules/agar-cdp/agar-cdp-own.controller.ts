import {AGAR_ASSESSMENT_STATUS_HEADER} from '@imbc/contracts';
import {Controller,Get,Query,Req} from '@nestjs/common';
import type {Request} from 'express';
import {auditIp} from '../../common/audit-ip.js';
import type {AuthContext} from '../auth/auth.types.js';
import {Auth,Can} from '../auth/guards.js';
import {AgarCdpService} from './agar-cdp.service.js';
/** IMBC22 own status only; no record mutation, reports or Class C history. */
@Controller('v1/profiles/own/agar-cdp-statuses')
export class AgarCdpOwnStatusesController{
 constructor(private readonly records:AgarCdpService){}
 @Get() @Can('tier.read_products') read(@Auth() a:AuthContext,@Query() q:unknown,@Req() r:Request){return this.records.ownStatuses(a.user,q,auditIp(r),r.header(AGAR_ASSESSMENT_STATUS_HEADER)==='1');}
}
