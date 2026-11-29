import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import { Auth, Can } from '../auth/guards.js';
import type { AuthContext } from '../auth/auth.types.js';
import { InquiryContextGuard } from './thread-access.js';
import { PortalInquiriesService } from './thread-service.js';

/** OP-05 / GEN-08: personal reads are explicit; opening or polling the list does not mark messages read. */
@Controller('v1/inquiries')
@UseGuards(InquiryContextGuard)
export class PortalInquiriesController {
  constructor(private readonly s: PortalInquiriesService) {}
  @Get() @Can('inquiry.read') list(@Auth() a: AuthContext, @Query() q: unknown, @Req() r: Request) {
    return this.s.list(a.user, q, auditIp(r));
  }
  @Post('read-all') @HttpCode(200) @Can('inquiry.read') readAll(
    @Auth() a: AuthContext,
    @Body() b: unknown,
    @Req() r: Request,
  ) {
    return this.s.readAll(a.user, b, auditIp(r));
  }
  @Get('badge') @Can('inquiry.read') badge(@Auth() a: AuthContext, @Req() r: Request) {
    return this.s.badge(a.user, auditIp(r));
  }
  @Get('recipients') @Can('inquiry.write') recipients(@Auth() a: AuthContext, @Query() q:unknown,@Req() r:Request){return this.s.recipients(a.user,q,auditIp(r));}
  @Get(':id') @Can('inquiry.read') detail(@Auth() a: AuthContext, @Param('id') id: string, @Req() r: Request) {
    return this.s.detail(a.user, id, auditIp(r));
  }
  @Post() @Can('inquiry.write') create(
    @Auth() a: AuthContext,
    @Body() b: unknown,
    @Headers('idempotency-key') k: unknown,
    @Req() r: Request,
  ) {
    return this.s.create(a.user, b, k, auditIp(r));
  }
  @Post(':id/messages') @HttpCode(200) @Can('inquiry.write') append(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k: unknown,
    @Req() r: Request,
  ) {
    return this.s.append(a.user, id, b, k, auditIp(r));
  }
  @Put(':id/read') @Can('inquiry.read') markRead(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Body() b: unknown,
    @Req() r: Request,
  ) {
    return this.s.markRead(a.user, id, b, auditIp(r));
  }
}
