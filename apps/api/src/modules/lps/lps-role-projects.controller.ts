import { Controller, Get, Headers, Param, Query, Req } from '@nestjs/common';
import { CATALOG_DOWNLOAD_CONTEXT_HEADER, LOCALES } from '@imbc/contracts';
import { z } from 'zod';
import type { Request } from 'express';
import { Auth, Can } from '../auth/guards.js';
import type { AuthContext } from '../auth/auth.types.js';
import { requireCatalogContext } from '../catalog/catalog-context.js';
import { auditIp } from '../../common/audit-ip.js';
import { LpsObserverProjectsService } from './lps-observer-projects.service.js';
import { LpsOperatorService } from './lps-operator.service.js';
const detail = z.strictObject({ locale: z.enum(LOCALES).default('kk') });
const context = (a: AuthContext, r: Request, k: string | undefined) => {
  requireCatalogContext(a, k);
  return { actor: a.user, ip: auditIp(r) };
};
@Controller('v1/lps/observer/projects')
export class LpsObserverProjectsController {
  constructor(private readonly projects: LpsObserverProjectsService) {}
  @Get() @Can('lps.read_open_projects') list(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Query() q: unknown,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    return this.projects.list(context(a, r, k), q);
  }
  @Get('overview') @Can('lps.read_open_projects') overview(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Query() q: unknown,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    return this.projects.overview(context(a, r, k), q);
  }
  @Get(':id') @Can('lps.read_open_projects') item(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('id') id: string,
    @Query() q: unknown,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    return this.projects.detail(context(a, r, k), id, detail.parse(q).locale);
  }
}
@Controller('v1/lps/director/projects')
export class LpsDirectorProjectsController {
  constructor(private readonly projects: LpsOperatorService) {}
  @Get() @Can('lps.read') list(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Query() q: unknown,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    return this.projects.projects(context(a, r, k), q, 'director');
  }
  @Get('overview') @Can('lps.dashboard') overview(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Query() q: unknown,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    return this.projects.projectOverview(context(a, r, k), q, 'director');
  }
  @Get(':id') @Can('lps.read') item(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('id') id: string,
    @Query() q: unknown,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    return this.projects.project(context(a, r, k), id, detail.parse(q).locale, 'director');
  }
}
// ADM-03 (prototype «Каталог → Локализация»): the administrator reads the same staff project grid as the director.
@Controller('v1/lps/administrator/projects')
export class LpsAdministratorProjectsController {
  constructor(private readonly projects: LpsOperatorService) {}
  @Get() @Can('lps.read') list(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Query() q: unknown,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    return this.projects.projects(context(a, r, k), q, 'administrator');
  }
  @Get('overview') @Can('lps.dashboard') overview(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Query() q: unknown,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    return this.projects.projectOverview(context(a, r, k), q, 'administrator');
  }
  @Get(':id') @Can('lps.read') item(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('id') id: string,
    @Query() q: unknown,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    return this.projects.project(context(a, r, k), id, detail.parse(q).locale, 'administrator');
  }
}

/** SME «Проекты по локализации» (prototype `localization`): the same register as the director, read as the expert. */
@Controller('v1/lps/expert/projects')
export class LpsExpertProjectsController {
  constructor(private readonly projects: LpsOperatorService) {}
  @Get() @Can('lps.read') list(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Query() q: unknown,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    return this.projects.projects(context(a, r, k), q, 'expert');
  }
  @Get('overview') @Can('lps.dashboard') overview(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Query() q: unknown,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    return this.projects.projectOverview(context(a, r, k), q, 'expert');
  }
  @Get(':id') @Can('lps.read') item(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('id') id: string,
    @Query() q: unknown,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    return this.projects.project(context(a, r, k), id, detail.parse(q).locale, 'expert');
  }
}
