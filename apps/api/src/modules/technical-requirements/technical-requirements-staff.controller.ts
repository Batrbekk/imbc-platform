import { Controller, Get, Header, Inject, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import { ENV, type Env } from '../../config/env.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import { SessionService } from '../auth/session.service.js';
import {
  ManufacturerTechnicalRequirementsService, requirementsStaffForbidden,
} from './technical-requirements-manufacturer.service.js';
import { isTechnicalRequirementsStaff, sameTechnicalRequirementsSession } from './technical-requirements-session.js';
import { isViewerLockWait, requirementsViewerProblem } from './technical-requirements-viewer.service.js';

@ApiTags('IMBC staff published technical requirements')
@Controller('v1/staff/technical-requirements')
export class StaffTechnicalRequirementsController {
  constructor(
    private readonly requirements: ManufacturerTechnicalRequirementsService,
    private readonly sessions: SessionService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get()
  @CanInClass('forecast.read', 'f_forecast')
  @Header('Cache-Control', 'private, no-store')
  async list(@Auth() auth: AuthContext, @Query() query: unknown, @Req() req: Request) {
    const ip = auditIp(req);
    const changed = () => requirementsViewerProblem(auth.user, 'technical_requirements_session_changed', 401);
    try {
      if (!isTechnicalRequirementsStaff(auth.user)) throw requirementsStaffForbidden(auth.user);
      const cookie: unknown = req.cookies?.[this.env.SESSION_COOKIE_NAME];
      const page = await this.sessions.withCurrentSession(
        typeof cookie === 'string' ? cookie : undefined, auth, async (current, tx, unexpired) => {
          if (!sameTechnicalRequirementsSession(auth, current, 'staff')) throw changed();
          const result = await this.requirements.list(current.user, query, ip, 'staff', tx);
          if (!unexpired()) throw changed();
          return result;
        },
      );
      if (!page) throw changed();
      return page;
    } catch (error) {
      await this.requirements.auditDeniedHandoff(error, auth.user, ip, 'staff', 'list');
      if (isViewerLockWait(error)) throw requirementsViewerProblem(auth.user, 'technical_requirements_viewer_busy', 503);
      throw error;
    }
  }
}
