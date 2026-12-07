import { lpsAttachmentCommandSchema, lpsAttachmentMediaTypes, lpsUuidSchema } from '@imbc/contracts';
import { Body, Controller, Param, Post, Put, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { auditIp } from '../../common/audit-ip.js';
import { ProblemException } from '../../common/problem.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import { FilesService } from '../files/files.service.js';
import { acceptUpload, uploadInterceptor } from '../files/upload.js';
import { UploadSlots } from '../files/upload-slots.js';
import { registerLpsAttachment } from './lps-project-attachment.js';
import { LpsService } from './lps.service.js';

/** A single form post stages bytes and commits the project, any new company, and the active file pin together. */
@ApiTags('LPS')
@ApiConsumes('multipart/form-data')
@Controller('v1/lps')
@CanInClass('lps.edit', 'g_lps')
@UseInterceptors(
  uploadInterceptor({ fields: 1, fieldSize: 384 * 1024, processingSlots: new UploadSlots({ process: 2, account: 1 }) }),
)
export class LpsAttachmentController {
  constructor(
    private readonly lps: LpsService,
    private readonly files: FilesService,
  ) {}
  @Post('entries/with-attachment')
  create(
    @Auth() auth: AuthContext,
    @Req() req: Request,
    @Body() raw: unknown,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.save(auth, req, raw, file, null);
  }
  @Put('entries/:id/with-attachment')
  update(
    @Auth() auth: AuthContext,
    @Req() req: Request,
    @Param('id') id: string,
    @Body() raw: unknown,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.save(auth, req, raw, file, lpsUuidSchema.parse(id));
  }
  private async save(
    auth: AuthContext,
    req: Request,
    raw: unknown,
    file: Express.Multer.File | undefined,
    id: string | null,
  ) {
    const { input } = z.strictObject({ input: z.string() }).parse(raw);
    let json: unknown;
    try {
      json = JSON.parse(input);
    } catch {
      throw new ProblemException(400, 'validation', 'Параметры проекта не прочитаны.');
    }
    const command = lpsAttachmentCommandSchema.parse(json),
      actor = auth.user;
    if (!['expert', 'administrator'].includes(actor.role) || actor.organizationType !== 'imbc')
      throw new ProblemException(403, 'forbidden', 'Нет доступа к проекту.');
    if (command.expectedAccountId !== actor.id || command.expectedOrganizationId !== actor.organizationId)
      throw new ProblemException(409, 'lps_attachment_changed', 'Сеанс изменился. Откройте проект заново.');
    const upload = await acceptUpload(file);
    if (!lpsAttachmentMediaTypes.some((t) => t === upload.mediaType))
      throw new ProblemException(415, 'file_type_not_allowed', 'Вложите PDF или XLSX.');
    return this.files.withStagedObject(upload, (key) => {
      const context = { actor, ip: auditIp(req) },
        register = registerLpsAttachment(this.files, actor, upload, key, command.expectedVersionId);
      return id
        ? this.lps.updateEntry(context, id, command.entry, register)
        : this.lps.createEntry(context, command.entry, register);
    });
  }
}
