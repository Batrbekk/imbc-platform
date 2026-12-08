import {
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Headers,
  HttpCode,
  Injectable,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { catalogDownloadContext } from '@imbc/contracts';
import type { Request } from 'express';
import { ProblemException } from '../../common/problem.js';
import { auditIp } from '../../common/audit-ip.js';
import { Auth, Can } from '../auth/guards.js';
import type { AuthContext } from '../auth/auth.types.js';
import { PortalDiligenceService } from './portal-diligence.service.js';
@Injectable()
export class PortalDiligenceContext implements CanActivate {
  canActivate(c: ExecutionContext) {
    const r = c.switchToHttp().getRequest<Request>(),
      h = r.headers['x-imbc-diligence-context'];
    if (!r.auth) throw new ProblemException(401, 'unauthenticated', 'Требуется вход');
    if ((r.method !== 'GET' || h !== undefined) && h !== catalogDownloadContext(r.auth.user))
      throw new ProblemException(409, 'context_changed', 'Изменился пользователь');
    return true;
  }
}
@Controller('v1/profiles/:id/portal-diligence')
@UseGuards(PortalDiligenceContext)
export class PortalDiligenceController {
  constructor(private readonly service: PortalDiligenceService) {}
  @Get() @Can('portal_diligence.read_summary') read(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Query() q: unknown,
    @Req() r: Request,
  ) {
    return this.service.read(a.user, id, q, auditIp(r), r.get('x-imbc-report-checks') === 'staff');
  }
  /** The version «Опубликовать версию отчёта» would store, built from the source (owner 06.12.2026; NFR-06: new address). */
  @Get('preview') @Can('imbc_records.edit') preview(@Auth() a: AuthContext, @Param('id') id: string, @Req() r: Request) {
    return this.service.preview(a.user, id, auditIp(r));
  }
  @Post('requests') @Can('inquiry.write') request(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k: unknown,
    @Req() r: Request,
  ) {
    return this.service.request(a.user, id, b, k, auditIp(r));
  }
  @Post('reports') @Can('imbc_records.edit') publish(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k: unknown,
    @Req() r: Request,
  ) {
    return this.service.publish(a.user, id, b, k, auditIp(r));
  }
}
@Controller('v1/portal-diligence/tasks')
@UseGuards(PortalDiligenceContext)
export class PortalDiligenceTasksController {
  constructor(private readonly service: PortalDiligenceService) {}
  @Get() @Can('imbc_records.edit') list(@Auth() a: AuthContext, @Query() q: unknown, @Req() r: Request) {
    return this.service.tasks(a.user, q, auditIp(r));
  }
  @Post(':id/complete') @HttpCode(200) @Can('imbc_records.edit') complete(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k: unknown,
    @Req() r: Request,
  ) {
    return this.service.complete(a.user, id, b, k, auditIp(r));
  }
}
