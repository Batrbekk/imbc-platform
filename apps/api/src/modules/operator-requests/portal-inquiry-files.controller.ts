import { ALLOWED_FILE_TYPES } from '@imbc/contracts';
import {
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Req,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
  UseGuards,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, Can } from '../auth/guards.js';
import { PRESENTATION_MEDIA_TYPE } from '../files/file-format.js';
import { contentDisposition } from '../files/files.controller.js';
import { InquiryContextGuard } from './thread-access.js';
import { inquiryUploadInterceptor } from './portal-inquiry-files.validation.js';
import { PortalInquiryFilesService } from './portal-inquiry-files.service.js';

@ApiTags('inquiries')
@Controller('v1/inquiries')
@UseGuards(InquiryContextGuard)
export class PortalInquiryFilesController {
  constructor(private readonly files: PortalInquiryFilesService) {}

  @Post('attachments')
  @HttpCode(201)
  @Header('Cache-Control', 'private, no-store')
  @Can('inquiry.write')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } },
  })
  @UseInterceptors(inquiryUploadInterceptor())
  upload(@Auth() auth: AuthContext, @UploadedFile() file: Express.Multer.File | undefined, @Req() req: Request) {
    return this.files.upload(auth.user, file, auditIp(req));
  }

  /** P1-03: discard an own upload that no message has taken. A sent file or another author's file is 404. */
  @Delete('attachments/:fileId')
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  @Can('inquiry.write')
  async discard(@Auth() auth: AuthContext, @Param('fileId') fileId: string, @Req() req: Request): Promise<void> {
    await this.files.discardUpload(auth.user, fileId, auditIp(req));
  }

  @Get(':id/attachments/:fileId')
  @Can('inquiry.read')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiProduces(...Object.keys(ALLOWED_FILE_TYPES), PRESENTATION_MEDIA_TYPE)
  async download(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Param('fileId') fileId: string,
    @Req() req: Request,
  ) {
    const abort = new AbortController();
    const disconnected = () => abort.abort();
    req.once('aborted', disconnected);
    req.res?.once('close', disconnected);
    if (req.readableAborted || req.res?.destroyed) disconnected();
    try {
      const file = await this.files.download(auth.user, id, fileId, auditIp(req), req.method === 'HEAD', abort.signal);
      return new StreamableFile(file.stream, {
        type: file.mimeType,
        length: file.sizeBytes,
        disposition: contentDisposition(file.name),
      });
    } finally {
      req.off('aborted', disconnected);
      req.res?.off('close', disconnected);
    }
  }
}
