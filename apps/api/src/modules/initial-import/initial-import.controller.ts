import { Body, Controller, Get, Header, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import { Auth, Can } from '../auth/guards.js';
import type { AuthContext } from '../auth/auth.types.js';
import { InitialImportService } from './initial-import.service.js';
import { PdfMappingService } from './pdf-mapping.service.js';
@Controller('v1/initial-migration')
export class InitialImportController {
  constructor(
    private readonly imports: InitialImportService,
    private readonly pdfMaps: PdfMappingService,
  ) {}
  @Get(':batchId/pdf-maps/:mapId/rows')
  @Can('imbc_records.read')
  @Header('Cache-Control', 'no-store')
  pdfRows(
    @Auth() auth: AuthContext,
    @Param('batchId') batchId: string,
    @Param('mapId') mapId: string,
    @Query() query: unknown,
    @Req() req: Request,
  ) {
    return this.pdfMaps.rows(auth.user, batchId, mapId, query, auditIp(req));
  }
  @Post(':batchId/pdf-maps/:mapId/rows/:rowId/attachment')
  @Can('imbc_records.edit')
  @Header('Cache-Control', 'no-store')
  pdfAttach(
    @Auth() auth: AuthContext,
    @Param('batchId') batchId: string,
    @Param('mapId') mapId: string,
    @Param('rowId') rowId: string,
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    return this.pdfMaps.attach(auth.user, batchId, mapId, rowId, body, auditIp(req));
  }
  @Get(':batchId/rows')
  @Can('lps.read')
  @Header('Cache-Control', 'no-store')
  rows(@Auth() auth: AuthContext, @Param('batchId') batchId: string, @Query() query: unknown, @Req() req: Request) {
    return this.imports.rows(auth.user, batchId, query, auditIp(req));
  }
  @Post(':batchId/rows/:rowId/resolutions')
  @Can('lps.edit')
  @Header('Cache-Control', 'no-store')
  resolve(
    @Auth() auth: AuthContext,
    @Param('batchId') batchId: string,
    @Param('rowId') rowId: string,
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    return this.imports.resolve(auth.user, batchId, rowId, body, auditIp(req));
  }
  @Get(':batchId/dry-run')
  @Can('lps.read')
  @Header('Cache-Control', 'no-store')
  dryRun(@Auth() auth: AuthContext, @Param('batchId') batchId: string, @Req() req: Request) {
    return this.imports.dryRun(auth.user, batchId, auditIp(req));
  }
  @Post(':batchId/seal')
  @Can('lps.edit')
  @Header('Cache-Control', 'no-store')
  seal(@Auth() auth: AuthContext, @Param('batchId') batchId: string, @Req() req: Request) {
    return this.imports.seal(auth.user, batchId, auditIp(req));
  }
  @Post(':batchId/acceptance')
  @Can('lps.read')
  @Header('Cache-Control', 'no-store')
  accept(@Auth() auth: AuthContext, @Param('batchId') batchId: string, @Body() body: unknown, @Req() req: Request) {
    return this.imports.accept(auth.user, batchId, body, auditIp(req));
  }
}
