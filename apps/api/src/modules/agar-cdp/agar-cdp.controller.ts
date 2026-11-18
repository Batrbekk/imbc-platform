import {Controller,Get,Post,Put,Body,Param,Query,Req,Headers} from '@nestjs/common';
import type {Request} from 'express';
import type {AuthContext} from '../auth/auth.types.js';
import {Auth,Can} from '../auth/guards.js';
import {auditIp} from '../../common/audit-ip.js';
import {AgarCdpService} from './agar-cdp.service.js';
@Controller('v1/profiles/:profileId/agar-cdp')
export class AgarCdpController{
 constructor(private readonly records:AgarCdpService){}
 @Get() @Can('imbc_records.read') list(@Auth() a:AuthContext,@Param('profileId') p:string,@Query() q:unknown,@Req() r:Request){return this.records.list(a.user,p,q,auditIp(r));}
 @Post() @Can('imbc_records.edit') create(@Auth() a:AuthContext,@Param('profileId') p:string,@Body() b:unknown,@Headers('idempotency-key') k:unknown,@Req() r:Request){return this.records.create(a.user,p,b,k,auditIp(r));}
 @Get('product-options') @Can('imbc_records.read') productOptions(@Auth() a:AuthContext,@Param('profileId') p:string,@Query() q:unknown,@Req() r:Request){return this.records.productOptions(a.user,p,q,auditIp(r));}
 @Get(':recordId') @Can('imbc_records.read') read(@Auth() a:AuthContext,@Param('profileId') p:string,@Param('recordId') id:string,@Req() r:Request){return this.records.read(a.user,p,id,auditIp(r));}
 @Put(':recordId') @Can('imbc_records.edit') update(@Auth() a:AuthContext,@Param('profileId') p:string,@Param('recordId') id:string,@Body() b:unknown,@Headers('idempotency-key') k:unknown,@Req() r:Request){return this.records.update(a.user,p,id,b,k,auditIp(r));}
 @Get(':recordId/history') @Can('imbc_records.read') history(@Auth() a:AuthContext,@Param('profileId') p:string,@Param('recordId') id:string,@Query() q:unknown,@Req() r:Request){return this.records.history(a.user,p,id,q,auditIp(r));}
}
