import { catalogDownloadContext, PORTAL_NEWS_FACETS_MEDIA } from '@imbc/contracts';
import { ProblemException } from '../../common/problem.js';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UseGuards,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Module,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuditModule } from '../../common/audit.service.js';
import { auditIp } from '../../common/audit-ip.js';
import { DatabaseModule } from '../../database/database.module.js';
import { Can, Auth } from '../auth/guards.js';
import type { AuthContext } from '../auth/auth.types.js';
import { PortalNewsService } from './portal-news.service.js';
@Controller('v1/news')
export class PortalNewsController {
  constructor(private readonly s: PortalNewsService) {}
  @Get() @Can('news.read') list(@Auth() a: AuthContext, @Query() q: unknown, @Req() r: Request) {
    const facets = r.accepts(['application/json', PORTAL_NEWS_FACETS_MEDIA]) === PORTAL_NEWS_FACETS_MEDIA;
    r.res?.vary('Accept');
    if (facets) r.res?.type(PORTAL_NEWS_FACETS_MEDIA);
    return this.s.list(a.user, q, auditIp(r), facets);
  }
  // Before `:id`: the digest choice of the reader (preliminary, owner's decision 30.11.2026; platform only, no email).
  @Get('digest') @Can('news.read') digest(@Auth() a: AuthContext, @Req() r: Request) {
    return this.s.digest(a.user, auditIp(r));
  }
  @Put('digest') @Can('news.read') setDigest(@Auth() a: AuthContext, @Body() b: unknown, @Req() r: Request) {
    return this.s.setDigest(a.user, b, auditIp(r));
  }
  @Get(':id') @Can('news.read') get(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Query('language') l: unknown,
    @Req() r: Request,
  ) {
    return this.s.detail(a.user, id, l, auditIp(r), r.query.projectLink==="1");
  }
}
@Injectable()
export class NewsContextGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<Request>(),
      v = req.headers['x-imbc-news-context'];
    if (v !== undefined && (!req.auth || typeof v !== 'string' || v !== catalogDownloadContext(req.auth.user)))
      throw new ProblemException(409, 'context_changed', 'Изменился пользователь');
    return true;
  }
}
@Controller('v1/admin/news')
@UseGuards(NewsContextGuard)
export class PortalNewsEditorialController {
  constructor(private readonly s: PortalNewsService) {}
  @Get('companies') @Can('news.manage') companies(@Auth() a: AuthContext, @Query('q') q: unknown, @Req() r: Request) {
    return this.s.companies(a.user, q, auditIp(r));
  }
  @Get() @Can('news.manage') list(@Auth() a: AuthContext, @Query() q: unknown, @Req() r: Request) {
    return this.s.adminList(a.user, q, auditIp(r));
  }
  @Post() @Can('news.manage') create(
    @Auth() a: AuthContext,
    @Body() b: unknown,
    @Headers('idempotency-key') k: unknown,
    @Req() r: Request,
  ) {
    return this.s.write(a.user, 'create', null, b, k, auditIp(r));
  }
  @Patch(':id') @Can('news.manage') edit(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k: unknown,
    @Req() r: Request,
  ) {
    return this.s.write(a.user, 'edit', id, b, k, auditIp(r));
  }
  @Post(':id/visibility') @HttpCode(200) @Can('news.manage') visibility(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k: unknown,
    @Req() r: Request,
  ) {
    return this.s.write(a.user, 'visibility', id, b, k, auditIp(r));
  }
  @Delete(':id') @Can('news.manage') remove(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k: unknown,
    @Req() r: Request,
  ) {
    return this.s.write(a.user, 'remove', id, b, k, auditIp(r));
  }
}
@Module({
  imports: [AuditModule, DatabaseModule],
  controllers: [PortalNewsController, PortalNewsEditorialController],
  providers: [NewsContextGuard, PortalNewsService],
})
export class PortalNewsModule {}
