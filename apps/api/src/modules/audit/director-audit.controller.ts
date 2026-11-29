import {
  CATALOG_DOWNLOAD_CONTEXT_HEADER,
  directorAuditQuerySchema,
  directorAuditExportQuerySchema,
} from '@imbc/contracts';
import { Controller, Get, Headers, Param, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Auth, Can } from '../auth/guards.js';
import type { AuthContext } from '../auth/auth.types.js';
import { ProblemException } from '../../common/problem.js';
import { requireCatalogContext } from '../catalog/catalog-context.js';
import { DirectorAuditService } from './director-audit.service.js';
const parse = <T>(s: z.ZodType<T>, input: unknown) => {
  const r = s.safeParse(input);
  if (!r.success) throw new ProblemException(400, 'validation_error', 'Неверные фильтры журнала.');
  return r.data;
};
@Controller('v1/audit/director/events')
export class DirectorAuditController {
  constructor(private readonly service: DirectorAuditService) {}
  @Get() @Can('audit.read') list(
    @Auth() a: AuthContext,
    @Query() q: unknown,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    requireCatalogContext(a, k);
    return this.service.list(a.user, parse(directorAuditQuerySchema, q));
  }
  @Get('export') @Can('audit.read') async export(
    @Auth() a: AuthContext,
    @Query() q: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    requireCatalogContext(a, k);
    const filters = parse(directorAuditExportQuerySchema, q);
    const abort = new AbortController(),
      aborted = () => abort.abort(),
      cleanup = () => {
        req.removeListener('aborted', aborted);
        res.removeListener('close', aborted);
      };
    req.once('aborted', aborted);
    res.once('close', aborted);
    try {
      const out = await this.service.export(a.user, filters, abort.signal);
      out.stream.once('end', cleanup);
      out.stream.once('close', cleanup);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Export-Row-Count', String(out.count));
      return new StreamableFile(out.stream, {
        type: 'text/csv; charset=utf-8',
        length: out.byteSize,
        disposition: 'attachment; filename="audit.csv"',
      });
    } catch (e) {
      cleanup();
      throw e;
    }
  }
  @Get(':id') @Can('audit.read') detail(
    @Auth() a: AuthContext,
    @Param('id') id: string,
    @Headers(CATALOG_DOWNLOAD_CONTEXT_HEADER) k?: string,
  ) {
    requireCatalogContext(a, k);
    if (!z.uuid().safeParse(id).success) throw new ProblemException(404, 'not_found', 'Событие не найдено.');
    return this.service.detail(a.user, id);
  }
}
