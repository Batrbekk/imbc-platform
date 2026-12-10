import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Injectable,
  Param,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { catalogDownloadContext, engagementFormatHeader, type WorkRow } from '@imbc/contracts';
import type { Request } from 'express';
import { Auth, Can } from '../auth/guards.js';
import type { AuthContext } from '../auth/auth.types.js';
import { auditIp } from '../../common/audit-ip.js';
import { ProblemException } from '../../common/problem.js';
import { contentDisposition } from '../files/files.controller.js';
import { inquiryUploadInterceptor } from '../operator-requests/portal-inquiry-files.validation.js';
import { PrivateWorkService } from './service.js';
@Injectable()
export class PrivateWorkContext implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const r = ctx.switchToHttp().getRequest<Request>(),
      wanted = r.headers['x-imbc-work-context'];
    if (!r.auth) throw new ProblemException(401, 'unauthenticated', 'Требуется вход');
    if (wanted !== undefined && wanted !== catalogDownloadContext(r.auth.user))
      throw new ProblemException(409, 'work_context_changed', 'Сменился пользователь');
    return true;
  }
}
// Keep already-open tabs on the original strict v1 shape during a rolling deployment.
function rowForClient<T extends WorkRow | { id: string; deleted: true }>(r: Request, value: T) {
  if (r.headers[engagementFormatHeader] === '1' || !('engagementStage' in value)) return value;
  const copy = { ...value };
  delete copy.engagementStage;
  return copy;
}
@Controller('v1/operator/companies/:profileId/work')
@UseGuards(PrivateWorkContext)
export class PrivateWorkController {
  constructor(private readonly s: PrivateWorkService) {}
  @Get() @Can('operator_marks.write') async list(@Auth() a: AuthContext, @Param('profileId') p: string, @Req() r: Request) {
    const result = await this.s.list(a.user, p, auditIp(r));
    if (r.headers[engagementFormatHeader] === '1') return result;
    const original = { ...result, items: result.items.map(row => rowForClient(r, row)) };
    delete original.peerMarks;
    delete original.engagementStage;
    return original;
  }
  @Post() @Can('operator_marks.write') async create(
    @Auth() a: AuthContext,
    @Param('profileId') p: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k: unknown,
    @Req() r: Request,
  ) {
    return rowForClient(r, await this.s.mutate(a.user, p, null, 'create', b, k, auditIp(r)));
  }
  @Patch(':id') @Can('operator_marks.write') async update(
    @Auth() a: AuthContext,
    @Param('profileId') p: string,
    @Param('id') id: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k: unknown,
    @Req() r: Request,
  ) {
    return rowForClient(r, await this.s.mutate(a.user, p, id, 'update', b, k, auditIp(r)));
  }
  @Delete(':id') @Can('operator_marks.write') remove(
    @Auth() a: AuthContext,
    @Param('profileId') p: string,
    @Param('id') id: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k: unknown,
    @Req() r: Request,
  ) {
    return this.s.mutate(a.user, p, id, 'delete', b, k, auditIp(r));
  }
  @Post('attachments') @Can('operator_marks.write') @HttpCode(201) @UseInterceptors(inquiryUploadInterceptor()) upload(
    @Auth() a: AuthContext,
    @Param('profileId') p: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() r: Request,
  ) {
    return this.s.upload(a.user, p, file, auditIp(r));
  }
  @Get(':id/attachments/:fileId')
  @Can('operator_marks.write')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async download(
    @Auth() a: AuthContext,
    @Param('profileId') p: string,
    @Param('id') id: string,
    @Param('fileId') f: string,
    @Req() r: Request,
  ) {
    return downloadPrivateWork(this.s, a.user, p, id, f, r, 'operator');
  }
}

@Controller('v1/profiles/:profileId/operator-activity')
@UseGuards(PrivateWorkContext)
export class StaffOperatorActivityController {
  constructor(private readonly s: PrivateWorkService) {}
  @Get() @Can('operator_notes.read') list(
    @Auth() a: AuthContext, @Param('profileId') p: string, @Query() q: unknown, @Req() r: Request,
  ) {
    return this.s.listStaff(a.user, p, q, auditIp(r));
  }
  /** Counts for the director's «Взаимодействия»: no content, so no audit of contents (only a refusal is recorded).
   * P1-05 (05.12.2026): the director no longer has `operator_notes.read`; the counts come under `imbc_records.read`. */
  @Get('summary') @Can('imbc_records.read') summary(
    @Auth() a: AuthContext, @Param('profileId') p: string, @Req() r: Request,
  ) {
    return this.s.summary(a.user, p, auditIp(r));
  }
  @Get(':id/attachments/:fileId') @Can('operator_notes.read')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  download(
    @Auth() a: AuthContext, @Param('profileId') p: string, @Param('id') id: string,
    @Param('fileId') f: string, @Req() r: Request,
  ) {
    return downloadPrivateWork(this.s, a.user, p, id, f, r, 'staff');
  }
}

async function downloadPrivateWork(
  service: PrivateWorkService, actor: AuthContext['user'], p: string, id: string, f: string,
  r: Request, audience: 'operator' | 'staff',
) {
  const c = new AbortController(), abort = () => c.abort();
  r.once('aborted', abort);
  r.res?.once('close', abort);
  if (r.readableAborted || r.res?.destroyed) abort();
  try {
    const x = await service.download(actor, p, id, f, auditIp(r), r.method === 'HEAD', c.signal, audience);
    return new StreamableFile(x.stream, { type: x.mime, length: x.size, disposition: contentDisposition(x.name) });
  } finally {
    r.off('aborted', abort);
    r.res?.off('close', abort);
  }
}
