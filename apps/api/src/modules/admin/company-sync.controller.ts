import { Controller, Get, Header, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import { AdminCompanySyncService } from '../adata/admin-company-sync.service.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, Can } from '../auth/guards.js';

export { AdminCompanySyncService };

@ApiTags('admin')
@Controller('v1/admin/portal')
export class AdminCompanySyncController {
  constructor(private readonly sync: AdminCompanySyncService) {}

  /** Последний и следующий квартальный прогон, состояние Adata и e-Ondiris, квота периода. */
  @Get('integrations')
  @Can('external_sync.run')
  @Header('Cache-Control', 'private, no-store')
  integrations(@Auth() auth: AuthContext) {
    return this.sync.integrations(auth.user);
  }

  @Get('manufacturers/:profileId/sync')
  @Can('external_sync.run')
  @Header('Cache-Control', 'private, no-store')
  read(@Auth() auth: AuthContext, @Param('profileId') profileId: string) {
    return this.sync.read(auth.user, profileId);
  }

  /** Ручной запуск синхронизации Adata и e-Ondiris по одной компании (решение владельца 30.11.2026). */
  @Post('manufacturers/:profileId/sync')
  @HttpCode(202)
  @Can('external_sync.run')
  @Header('Cache-Control', 'private, no-store')
  request(@Auth() auth: AuthContext, @Param('profileId') profileId: string, @Req() req: Request) {
    return this.sync.request(auth.user, profileId, auditIp(req));
  }
}
