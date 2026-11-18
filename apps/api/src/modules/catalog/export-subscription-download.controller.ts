import { exportSubscriptionDownloadQuerySchema } from '@imbc/contracts';
import { Controller, Get, Header, Param, Query, Req, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { auditIp } from '../../common/audit-ip.js';
import { parseOrThrow } from '../../common/problem.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import { contentDisposition } from '../files/files.controller.js';
import { ExportSubscriptionDownloadService } from './export-subscription-download.service.js';

@ApiTags('Operator export subscription files')
@Controller('v1/catalog/subscriptions/files')
export class ExportSubscriptionDownloadsController {
  constructor(private readonly downloads: ExportSubscriptionDownloadService) {}

  @Get(':id/content')
  @CanInClass('subscriptions.manage', 'd_operator')
  @Header('Cache-Control', 'private, no-store')
  async content(
    @Auth() auth: AuthContext, @Param('id') id: string, @Query() input: unknown, @Req() request: Request, @Res({ passthrough: true }) res: Response,
  ) {
    const parsed = parseOrThrow(z.uuid(), id);
    const scope = parseOrThrow(exportSubscriptionDownloadQuerySchema, input);
    const abort = new AbortController();
    const stop = () => abort.abort();
    const detach = () => { request.off('aborted', stop); res.off('close', stop); };
    request.once('aborted', stop);
    res.once('close', stop);
    try {
      const file = await this.downloads.open(auth.user, parsed, auditIp(request), request.method === 'HEAD', abort.signal, scope);
      if (!file.stream) {
        detach();
        res.setHeader('Content-Type', file.mediaType);
        res.setHeader('Content-Disposition', contentDisposition(file.filename));
        res.setHeader('Content-Length', String(file.byteSize));
        return;
      }
      file.stream.once('end', detach);
      file.stream.once('close', detach);
      return new StreamableFile(file.stream, {
        type: file.mediaType, disposition: contentDisposition(file.filename), length: file.byteSize,
      });
    } catch (error) { detach(); throw error; }
  }
}
