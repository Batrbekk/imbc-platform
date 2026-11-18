import { MIGRATION_INVITATION_ACCOUNT_HEADER, migrationInvitationReviewSchema } from '@imbc/contracts';
import { Body, Controller, Get, Header, Headers, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { auditIp } from '../../common/audit-ip.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { ENV, type Env } from '../../config/env.js';
import { Auth, Can } from '../auth/guards.js';
import type { AuthContext } from '../auth/auth.types.js';
import { MigrationInvitesService } from './migration-invites.service.js';

@Controller('v1/admin/migration-invitations')
@Can('migration.invite')
export class MigrationInvitesController {
  constructor(private readonly invites: MigrationInvitesService, @Inject(ENV) private readonly env: Env) {}

  private cookie(req: Request, auth: AuthContext, expectedAccount?: string): string | undefined {
    if (expectedAccount !== undefined && auth.user.id !== expectedAccount) {
      throw new ProblemException(409, 'migration_invitation_session_changed', 'Откройте отчёт заново в текущем сеансе');
    }
    const value: unknown = req.cookies?.[this.env.SESSION_COOKIE_NAME];
    return typeof value === 'string' ? value : undefined;
  }

  @Get()
  @Header('Cache-Control','no-store')
  currentBatch(@Auth() auth: AuthContext, @Req() req: Request,
    @Headers(MIGRATION_INVITATION_ACCOUNT_HEADER) account?: string) {
    return this.invites.currentBatch(auth, this.cookie(req, auth, account), auditIp(req));
  }

  @Get(':batchId')
  @Header('Cache-Control','no-store')
  plan(@Auth() auth: AuthContext, @Req() req: Request, @Param('batchId') batch: string,
    @Headers(MIGRATION_INVITATION_ACCOUNT_HEADER) account?: string) {
    return this.invites.plan(auth, this.cookie(req, auth, account), parseOrThrow(z.uuid(), batch), auditIp(req));
  }

  @Post(':batchId')
  @HttpCode(200)
  @Header('Cache-Control','no-store')
  start(@Auth() auth: AuthContext, @Req() req: Request, @Param('batchId') batch: string,
    @Body() body: unknown, @Headers(MIGRATION_INVITATION_ACCOUNT_HEADER) account?: string) {
    const { reviewToken } = parseOrThrow(migrationInvitationReviewSchema, body);
    return this.invites.start(auth, this.cookie(req, auth, account), parseOrThrow(z.uuid(), batch), reviewToken, auditIp(req));
  }
}
