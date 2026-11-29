import { Body, Controller, Delete, Get, Headers, Module, Param, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuditModule } from '../../common/audit.service.js';
import { auditIp } from '../../common/audit-ip.js';
import { DatabaseModule } from '../../database/database.module.js';
import { Can, Auth } from '../auth/guards.js';
import type { AuthContext } from '../auth/auth.types.js';
import { PortalHelpService } from './portal-help.service.js';
@Controller('v1/help')
export class HelpController {
  constructor(private readonly svc: PortalHelpService) {}
  @Get() @Can('help.read') feed(
    @Auth() a: AuthContext,
    @Query('language') l: unknown,
    @Headers('x-imbc-help-context') ctx: string | undefined,
    @Req() req: Request,
  ) {
    return this.svc.feed(a.user, l, ctx, auditIp(req));
  }
}
@Controller('v1/admin/help')
export class HelpEditorController {
  constructor(private readonly svc: PortalHelpService) {}
  @Get() @Can('help.manage') list(
    @Auth() a: AuthContext,
    @Headers('x-imbc-help-context') ctx: string | undefined,
    @Req() req: Request,
  ) {
    return this.svc.list(a.user, ctx, auditIp(req));
  }
  @Put('articles/:id') @Can('help.manage') save(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Body() b: unknown,
    @Headers('x-imbc-help-context') ctx: string | undefined,
    @Req() req: Request,
  ) {
    return this.svc.save(a.user, id, b, ctx, auditIp(req));
  }
  @Delete('articles/:id') @Can('help.manage') remove(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Body() b: unknown,
    @Headers('x-imbc-help-context') ctx: string | undefined,
    @Req() req: Request,
  ) {
    return this.svc.remove(a.user, id, b, ctx, auditIp(req));
  }
  @Put('support') @Can('help.manage') contact(
    @Auth() a: AuthContext,
    @Body() b: unknown,
    @Headers('x-imbc-help-context') ctx: string | undefined,
    @Req() req: Request,
  ) {
    return this.svc.setContact(a.user, b, ctx, auditIp(req));
  }
}
@Module({
  imports: [DatabaseModule, AuditModule],
  providers: [PortalHelpService],
  controllers: [HelpController, HelpEditorController],
})
export class PortalHelpModule {}
