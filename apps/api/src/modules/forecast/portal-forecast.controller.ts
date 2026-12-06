import {
  Body,
  CanActivate,
  Controller,
  Delete,
  ExecutionContext,
  Get,
  Header,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER, technicalRequirementsPageQuerySchema } from '@imbc/contracts';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { Auth, CanInClass } from '../auth/guards.js';
import type { AuthContext } from '../auth/auth.types.js';
import { PortalForecastService } from './portal-forecast.service.js';
import { ProblemException, parseOrThrow } from '../../common/problem.js';
import { auditIp } from '../../common/audit-ip.js';
import { SessionService, isInitialNdaPending } from '../auth/session.service.js';
import { ENV, type Env } from '../../config/env.js';
import { TechnicalRequirementsViewerService } from '../technical-requirements/technical-requirements-viewer.service.js';
import { acceptUpload, uploadInterceptor } from '../files/upload.js';
const uuid = (v: unknown) => parseOrThrow(z.uuid(), v),
  scope = (a: AuthContext, r: Request) => {
    if (
      r.get('x-imbc-forecast-account') !== a.user.id ||
      r.get('x-imbc-forecast-organization') !== a.user.organizationId
    )
      throw new ProblemException(409, 'forecast_reviewer_changed', 'Сеанс изменился.');
  };
@Injectable()
export class ForecastPdfUploadGuard implements CanActivate {
  constructor(private readonly service: PortalForecastService) {}
  async canActivate(ctx: ExecutionContext) {
    const r = ctx.switchToHttp().getRequest<Request>();
    if (!r.auth) throw new ProblemException(401, 'unauthenticated', 'Требуется вход.');
    scope(r.auth, r);
    const d = await this.service.desk(r.auth.user, uuid(r.params.version));
    const rev = r.get('x-imbc-forecast-revision');
    const item = d.items.find((i) => i.commodityId === r.params.commodity);
    // Решение владельца 01.12.2026: a published category without a PDF may get one later; nothing is replaced.
    if (
      String(d.revision) !== rev ||
      d.revision < 1 ||
      !item ||
      (d.state !== 'draft' && item.document !== null)
    )
      throw new ProblemException(409, 'forecast_draft_changed', 'Черновик изменился.');
    return true;
  }
}
@Controller('v1/admin/forecast/editions')
@CanInClass('forecast.manage', 'f_forecast')
export class PortalForecastAdminController {
  constructor(private readonly service: PortalForecastService) {}
  @Get() @Header('Cache-Control', 'private, no-store') history(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Query() raw: unknown,
  ) {
    scope(a, r);
    const { offset } = parseOrThrow(
      z.strictObject({
        offset: z
          .string()
          .regex(/^(0|[1-9]\d{0,4}|100000)$/)
          .optional(),
      }),
      raw,
    );
    return this.service.history(a.user, Number(offset ?? 0));
  }
  @Get(':version') @Header('Cache-Control', 'private, no-store') desk(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('version') id: string,
  ) {
    scope(a, r);
    return this.service.desk(a.user, uuid(id));
  }
  @Put(':version') @Header('Cache-Control', 'private, no-store') save(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('version') id: string,
    @Body() b: unknown,
  ) {
    scope(a, r);
    return this.service.save(a.user, uuid(id), b, auditIp(r));
  }
  // A-22: «Отменить импорт» of one unpublished prepared book (forecast.manage / forecast.publish of the class).
  @Delete(':version') @HttpCode(204) @Header('Cache-Control', 'private, no-store') discard(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('version') id: string,
  ) {
    scope(a, r);
    return this.service.discard(a.user, uuid(id), auditIp(r));
  }
  @Post(':version/commodities/:commodity/pdf')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(ForecastPdfUploadGuard)
  @UseInterceptors(uploadInterceptor())
  async upload(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('version') id: string,
    @Param('commodity') c: string,
    @UploadedFile() f: Express.Multer.File | undefined,
  ) {
    scope(a, r);
    return this.service.upload(
      a.user,
      uuid(id),
      uuid(c),
      Number(r.get('x-imbc-forecast-revision')),
      await acceptUpload(f),
      auditIp(r),
    );
  }
  @Post(':version/publish') @HttpCode(200) @Header('Cache-Control', 'private, no-store') publish(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('version') id: string,
    @Body() b: unknown,
  ) {
    scope(a, r);
    return this.service.publish(a.user, uuid(id), b, auditIp(r));
  }
  @Post(':release/restore') @Header('Cache-Control', 'private, no-store') restore(
    @Auth() a: AuthContext,
    @Req() r: Request,
    @Param('release') id: string,
    @Body() b: unknown,
  ) {
    scope(a, r);
    return this.service.restore(a.user, uuid(id), b, auditIp(r));
  }
}
@Controller('v1')
export class PortalForecastDocumentsController {
  constructor(
    private readonly portal: PortalForecastService,
    private readonly pdf: TechnicalRequirementsViewerService,
    private readonly sessions: SessionService,
    @Inject(ENV) private readonly env: Env,
  ) {}
  @Get('forecast/commodity-documents')
  @CanInClass('forecast.read', 'f_forecast')
  @Header('Cache-Control', 'private, no-store')
  list(@Auth() a: AuthContext, @Req() r: Request) {
    scope(a, r);
    return this.portal.read(a.user);
  }
  @Post('forecast/commodity-documents/:target/:commodity/page')
  @CanInClass('forecast.read', 'f_forecast')
  @HttpCode(200)
  page(
    @Auth() a: AuthContext,
    @Param('target') target: string,
    @Param('commodity') c: string,
    @Body() raw: unknown,
    @Req() r: Request,
    @Res() res: Response,
  ) {
    return this.send(a, uuid(target), uuid(c), raw, r, res, false);
  }
  @Post('admin/forecast/editions/:target/commodities/:commodity/page')
  @CanInClass('forecast.manage', 'f_forecast')
  @HttpCode(200)
  adminPage(
    @Auth() a: AuthContext,
    @Param('target') target: string,
    @Param('commodity') c: string,
    @Body() raw: unknown,
    @Req() r: Request,
    @Res() res: Response,
  ) {
    return this.send(a, uuid(target), uuid(c), raw, r, res, true);
  }
  @Post('imbc/forecast/editions/:target/commodities/:commodity/page')
  @CanInClass('forecast.publish', 'f_forecast')
  @HttpCode(200)
  expertPage(
    @Auth() a: AuthContext,
    @Param('target') target: string,
    @Param('commodity') c: string,
    @Body() raw: unknown,
    @Req() r: Request,
    @Res() res: Response,
  ) {
    return this.send(a, uuid(target), uuid(c), raw, r, res, true);
  }
  private async send(
    a: AuthContext,
    target: string,
    c: string,
    raw: unknown,
    r: Request,
    res: Response,
    admin: boolean,
  ) {
    scope(a, r);
    const input = parseOrThrow(technicalRequirementsPageQuerySchema, raw);
    if (input.expectedAccountId !== a.user.id || input.expectedOrganizationId !== a.user.organizationId)
      throw new ProblemException(409, 'forecast_reviewer_changed', 'Сеанс изменился.');
    const stop = new AbortController(),
      abort = () => stop.abort();
    r.once('aborted', abort);
    res.once('close', abort);
    if (r.aborted || res.destroyed) abort();
    let release: (() => void) | undefined;
    let committed = false;
    try {
      const binding = await this.portal.binding(a.user, target, c, admin);
      const image = await this.pdf.renderRegisteredPdf(a.user, input, stop.signal, binding, 'forecast_commodity_pdf');
      release = image.release;
      const changed = () => new ProblemException(409, 'forecast_edition_changed', 'Обновите открытую версию.');
      const value: unknown = r.cookies?.[this.env.SESSION_COOKIE_NAME];
      const ok = await this.sessions.withCurrentSession(
        typeof value === 'string' ? value : undefined,
        a,
        async (cur, tx, alive) => {
          if (
            !cur.mfaPassed ||
            !cur.responsibilityAccepted ||
            isInitialNdaPending(cur) ||
            cur.sessionId !== a.sessionId ||
            cur.user.role !== a.user.role ||
            cur.user.id !== a.user.id ||
            cur.user.organizationId !== a.user.organizationId
          )
            throw changed();
          const fresh = await this.portal.binding(cur.user, target, c, admin, tx);
          if (
            !isDeepStrictEqual(fresh, binding) ||
            (await this.pdf.registeredObject(tx, binding, true, 'forecast_commodity_pdf')) !== image.storageKey ||
            !alive() ||
            stop.signal.aborted ||
            res.destroyed
          )
            throw changed();
          res.setHeader('Cache-Control', 'private, no-store');
          res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader(TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER, image.pages);
          res.setHeader('Content-Type', 'image/png');
          res.setHeader('Content-Length', image.png.length);
          const finish = () => {
            clearTimeout(timer);
            res.removeListener('finish', finish);
            res.removeListener('close', finish);
            image.release();
          };
          const timer = setTimeout(() => {
            res.destroy();
            finish();
          }, 8000);
          timer.unref();
          res.once('finish', finish);
          res.once('close', finish);
          committed = true;
          res.status(200).end(image.png);
          return true;
        },
      );
      if (!ok) throw changed();
    } catch (e) {
      if (!res.headersSent) throw e;
    } finally {
      if (!committed) release?.();
      r.removeListener('aborted', abort);
      res.removeListener('close', abort);
    }
  }
}

// SME-06, P1-10: the base class is the administrator's route (forecast.manage, 0124); this one is the SME's.
@Controller('v1/imbc/forecast/editions')
@CanInClass('forecast.publish', 'f_forecast')
export class ExpertForecastEditionsController extends PortalForecastAdminController {
  constructor(service: PortalForecastService) { super(service); }
}
