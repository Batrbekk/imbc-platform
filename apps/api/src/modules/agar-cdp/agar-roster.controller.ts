import { Controller, Get, Header, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, Can } from '../auth/guards.js';
import { AgarRosterService } from './agar-roster.service.js';

/** Реестр участников AGAR/CDP по всем компаниям (IMBC-23/24): только чтение, право записей AGAR/CDP (GEN-08). */
@ApiTags('AGAR roster')
@Controller('v1/imbc/agar-participants')
export class AgarRosterController {
  constructor(private readonly roster: AgarRosterService) {}

  @Get()
  @Can('imbc_records.read')
  @Header('Cache-Control', 'private, no-store')
  list(@Auth() auth: AuthContext, @Query() query: unknown, @Req() req: Request) {
    return this.roster.participants(auth.user, query, auditIp(req));
  }
}
