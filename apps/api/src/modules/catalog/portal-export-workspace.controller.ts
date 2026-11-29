import { Body, Controller, Get, Header, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import { PortalExportWorkspaceService } from './portal-export-workspace.service.js';

@ApiTags('Personal catalog exports')
@Controller('v1/catalog/subscriptions')
@CanInClass('subscriptions.manage', 'd_operator')
export class PortalExportWorkspaceController {
  constructor(private readonly service: PortalExportWorkspaceService) {}
  @Get('workspace')
  @Header('Cache-Control', 'private, no-store')
  list(@Auth() a: AuthContext, @Query() q: unknown, @Req() r: Request) {
    return this.service.list(a.user, q, auditIp(r));
  }
  @Get('history')
  @Header('Cache-Control', 'private, no-store')
  history(@Auth() a: AuthContext, @Query() q: unknown, @Req() r: Request) {
    return this.service.history(a.user, q, auditIp(r));
  }
  @Post(':id/preview')
  @Header('Cache-Control', 'private, no-store')
  preview(@Auth() a: AuthContext, @Param('id') id: string, @Body() q: unknown, @Req() r: Request) {
    return this.service.preview(a.user, id, q, auditIp(r));
  }
  @Put(':id/settings')
  @Header('Cache-Control', 'private, no-store')
  edit(@Auth() a: AuthContext, @Param('id') id: string, @Body() q: unknown, @Req() r: Request) {
    return this.service.edit(a.user, id, q, auditIp(r));
  }
  @Post('on-demand')
  @Header('Cache-Control', 'private, no-store')
  generate(@Auth() a: AuthContext, @Body() q: unknown, @Req() r: Request) {
    return this.service.generate(a.user, q, auditIp(r));
  }
}
