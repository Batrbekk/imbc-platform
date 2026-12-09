import { CATALOG_TIER_MATCH_HEADER, CATALOG_AGAR_ROSTER_HEADER, CATALOG_DOWNLOAD_CONTEXT_HEADER, CATALOG_OVERVIEW_ROSTER_HEADER, LOCALES, catalogFilterSchema } from '@imbc/contracts';
import { Controller, Get, Header, Headers, Inject, Param, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type {Request} from 'express';
import {ENV,type Env} from '../../config/env.js';
import { parseOrThrow } from '../../common/problem.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, Can } from '../auth/guards.js';
import { CatalogService } from './catalog.service.js';
import { requireCatalogContext } from './catalog-context.js';
import { auditIp } from '../../common/audit-ip.js';

@ApiTags('catalog')
@Controller('v1')
export class CatalogController {
  constructor(private readonly catalog: CatalogService,@Inject(ENV) private readonly env:Env) {}

  /** Поиск по видимым верифицированным профилям; фильтры — те же, что в адресе страницы (OPR-01…08). */
  // NFR-11 / OPR-04: preserve the common no-store response; Vary describes only the negotiated representation.
  @Get('catalog/search')
  @Header('Vary',CATALOG_AGAR_ROSTER_HEADER+', '+CATALOG_TIER_MATCH_HEADER)
  @Can('catalog.search')
  search(@Query() query: Record<string, unknown>, @Auth() auth: AuthContext,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) expected?: string,
    @Headers(CATALOG_AGAR_ROSTER_HEADER) rosterVersion?: string, @Headers(CATALOG_TIER_MATCH_HEADER) matchVersion?:string) {
    requireCatalogContext(auth, expected);
    const parsed=parseOrThrow(catalogFilterSchema,query),normalized=catalogFilterSchema.parse(Object.fromEntries(Object.entries(parsed).filter(([,value])=>value!==undefined)));
    // OP-01: a pre-roster tab has a strict decoder. Its wire envelope must remain unchanged.
    return auth.user ? this.catalog.search(normalized,auth.scope!,auth.user,rosterVersion==='1',matchVersion==='1') : this.catalog.search(normalized,auth.scope!);
  }

  /** OPR-02: commodity types offered by the visible catalogue — the choices of the catalogue, overview and selection filters. */
  @Get('catalog/commodity-types')
  @Can('catalog.search')
  commodityTypes(@Auth() auth: AuthContext, @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) expected?: string) {
    requireCatalogContext(auth, expected);
    return this.catalog.commodityTypesInUse(auth.user);
  }

  /**
   * Страница компании из каталога, только для чтения (OPR-09…12): строка проекции catalog_visible.
   * Профиль вне проекции — 404 для любой роли; focal point — только роли с focal_point.read (GEN-13).
   */
  @Get('catalog/companies/:profileId')
  @Can('catalog.search')
  company(@Param('profileId') profileId: string, @Auth() auth: AuthContext, @Req() req: Request,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) expected?: string) {
    requireCatalogContext(auth, expected);
    // A-19 (OBS-S12, M-09.2): the event «Открыт профиль компании» keeps the trusted source address (the proxy rule of auditIp).
    return this.catalog.company(parseOrThrow(z.uuid(), profileId), auth.user.role, auth.user, auditIp(req));
  }

  @Get('dashboard/director-summary')
  @Can('dashboard.director_summary')
  directorSummary(@Auth() auth:AuthContext,@Req() req:Request,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) expected?:string){
    requireCatalogContext(auth,expected);
    const cookie:unknown=req.cookies?.[this.env.SESSION_COOKIE_NAME];
    return this.catalog.directorSummary(auth,typeof cookie==='string'?cookie:undefined);
  }

  // OPR-31…34: `x-imbc-overview-roster: omit` — the client already shows the filter-independent AGAR summary.
  @Get('sme/catalog-overview')
  @Header('Vary',CATALOG_OVERVIEW_ROSTER_HEADER)
  @Can('review.take')
  smeOverview(@Query() query:Record<string,unknown>,@Auth() auth:AuthContext,@Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) expected?:string,
    @Headers(CATALOG_OVERVIEW_ROSTER_HEADER) roster?:string){
    requireCatalogContext(auth,expected);
    return this.catalog.smeOverview(parseOrThrow(catalogFilterSchema,query),auth.user,parseOrThrow(z.enum(LOCALES).optional(),query.lang),roster==='omit');
  }

  @Get('dashboard/overview')
  @Header('Vary',CATALOG_OVERVIEW_ROSTER_HEADER)
  @Can('dashboard.read')
  overview(@Query() query:Record<string,unknown>,@Auth() auth:AuthContext,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) expected?: string,
    @Headers(CATALOG_OVERVIEW_ROSTER_HEADER) roster?: string) {
    requireCatalogContext(auth, expected);
    return this.catalog.overview(parseOrThrow(catalogFilterSchema,query),auth.user,parseOrThrow(z.enum(LOCALES).optional(),query.lang),roster==='omit');
  }

  @Get('dashboard')
  @Can('dashboard.read')
  dashboard(@Query() query:Record<string,unknown>,@Auth() auth:AuthContext,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) expected?: string) {
    requireCatalogContext(auth, expected);
    return this.catalog.dashboard(parseOrThrow(catalogFilterSchema,query),auth.user);
  }
}
