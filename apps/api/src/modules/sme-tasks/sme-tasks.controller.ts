import { Body, Controller, Get, Headers, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CATALOG_DOWNLOAD_CONTEXT_HEADER, catalogDownloadContext } from '@imbc/contracts';
import { auditIp } from '../../common/audit-ip.js';
import { ProblemException } from '../../common/problem.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, Can } from '../auth/guards.js';
import { requireCatalogContext } from '../catalog/catalog-context.js';
import { SmeTasksService } from './sme-tasks.service.js';
function write(a: AuthContext, h: string | undefined) {
  if (h !== catalogDownloadContext(a.user))
    throw new ProblemException(409, 'catalog_context_changed', 'Учётная запись изменилась. Откройте страницу заново.');
}
@Controller('v1/sme')
export class SmeTasksController {
  constructor(private readonly service: SmeTasksService) {}
  @Get('overview') @Can('review.take') overview(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) h?: string,
  ) {
    requireCatalogContext(a, h);
    return this.service.overview(a.user, auditIp(r));
  }
  @Get('tasks') @Can('review.take') list(
    @Auth() a: AuthContext,
    @Query() q: Record<string, unknown>,
    @Req() r: Request,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) h?: string,
  ) {
    requireCatalogContext(a, h);
    return this.service.list(a.user, 'expert', q, auditIp(r));
  }
  @Get('tasks/:kind/:id') @Can('review.take') detail(
    @Auth() a: AuthContext,
    @Param('kind') k: string,
    @Param('id') id: string,
    @Req() r: Request,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) h?: string,
  ) {
    requireCatalogContext(a, h);
    return this.service.detail(a.user, 'expert', k, id, auditIp(r));
  }
  @Post('tasks/:kind/:id/claim') @Can('review.take') claim(
    @Auth() a: AuthContext,
    @Param('kind') k: string,
    @Param('id') id: string,
    @Body() b: unknown,
    @Req() r: Request,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) h?: string,
  ) {
    write(a, h);
    return this.service.change(a.user, k, id, 'claim', b, auditIp(r));
  }
  @Post('tasks/:kind/:id/release') @Can('review.take') release(
    @Auth() a: AuthContext,
    @Param('kind') k: string,
    @Param('id') id: string,
    @Body() b: unknown,
    @Req() r: Request,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) h?: string,
  ) {
    write(a, h);
    return this.service.change(a.user, k, id, 'release', b, auditIp(r));
  }
  @Post('tasks/:kind/:id/survey-result') @Can('review.take') complete(
    @Auth() a: AuthContext,
    @Param('kind') k: string,
    @Param('id') id: string,
    @Body() b: unknown,
    @Req() r: Request,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) h?: string,
  ) {
    write(a, h);
    return this.service.change(a.user, k, id, 'complete', b, auditIp(r));
  }
}
@Controller('v1/admin/sme-tasks')
export class SmeTaskAssignmentsController {
  constructor(private readonly service: SmeTasksService) {}
  @Get() @Can('review.assign') list(
    @Auth() a: AuthContext,
    @Query() q: Record<string, unknown>,
    @Req() r: Request,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) h?: string,
  ) {
    requireCatalogContext(a, h);
    return this.service.list(a.user, 'administrator', q, auditIp(r));
  }
  @Get(':kind/:id') @Can('review.assign') detail(
    @Auth() a: AuthContext,
    @Param('kind') k: string,
    @Param('id') id: string,
    @Req() r: Request,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) h?: string,
  ) {
    requireCatalogContext(a, h);
    return this.service.detail(a.user, 'administrator', k, id, auditIp(r));
  }
  @Post(':kind/:id/assign') @Can('review.assign') assign(
    @Auth() a: AuthContext,
    @Param('kind') k: string,
    @Param('id') id: string,
    @Body() b: unknown,
    @Req() r: Request,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) h?: string,
  ) {
    write(a, h);
    return this.service.change(a.user, k, id, 'assign', b, auditIp(r));
  }
}
