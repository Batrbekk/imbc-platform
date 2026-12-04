import { Controller, Get, Inject, Param, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type pg from 'pg';
import { auditIp } from '../../common/audit-ip.js';
import { AuditService } from '../../common/audit.service.js';
import { PG_POOL } from '../../database/database.module.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import { readCompanyAssessment } from './survey-assessment.js';

/** «Оценка IMBC» компании (B12 от 03.12.2026): только роли с `imbc_assessment.read` (SME, ГД, Администратор IMBC). */
@ApiTags('site-surveys')
@Controller('v1/profiles/:profileId/imbc-assessment')
export class ImbcAssessmentController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}
  @Get()
  @CanInClass('imbc_assessment.read', 'c_imbc')
  read(@Auth() auth: AuthContext, @Param('profileId') id: string, @Req() req: Request) {
    return readCompanyAssessment(this.pool, this.audit, auth.user, id, auditIp(req));
  }
}
