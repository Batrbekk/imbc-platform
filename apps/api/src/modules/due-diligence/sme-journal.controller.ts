import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { Auth, CanInClass } from '../auth/guards.js';
import { auditIp } from '../../common/audit-ip.js';
import type { AuthContext } from '../auth/auth.types.js';
import { PortalDiligenceContext } from './portal-diligence.controller.js';
import { SmeJournalService } from './sme-journal.service.js';
@Controller('v1/portal-diligence/journal')
@UseGuards(PortalDiligenceContext)
export class SmeJournalController {
  constructor(private service: SmeJournalService) {}
  @Get() @CanInClass('imbc_records.read', 'c_imbc') page(
    @Auth() a: AuthContext,
    @Query() q: unknown,
    @Req() r: Request,
  ) {
    return this.service.page(a.user, q, auditIp(r));
  }
  @Get('companies') @CanInClass('imbc_records.read', 'c_imbc') companies(
    @Auth() a: AuthContext,
    @Query() q: unknown,
    @Req() r: Request,
  ) {
    return this.service.companies(a.user, q, auditIp(r));
  }
  @Get(':id') @CanInClass('imbc_records.read', 'c_imbc') detail(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Req() r: Request,
  ) {
    return this.service.detail(a.user, id, auditIp(r), r.get('x-imbc-report-checks') === 'staff');
  }
  @Post() @HttpCode(202) @CanInClass('external_checks.run', 'c_imbc') start(
    @Auth() a: AuthContext,
    @Body() b: unknown,
    @Headers('idempotency-key') k: unknown,
    @Req() r: Request,
  ) {
    return this.service.start(a.user, b, k, auditIp(r));
  }
}
