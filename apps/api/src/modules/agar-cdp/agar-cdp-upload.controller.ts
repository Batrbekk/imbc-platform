import {
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  HttpCode,
  Injectable,
  Param,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {CATALOG_DOWNLOAD_CONTEXT_HEADER} from '@imbc/contracts';
import {requireCatalogContext} from '../catalog/catalog-context.js';
import { auditIp } from '../../common/audit-ip.js';
import { ProblemException } from '../../common/problem.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, Can } from '../auth/guards.js';
import { acceptUpload, uploadInterceptor } from '../files/upload.js';
import { AgarCdpUploadService } from './agar-cdp-upload.service.js';
@Injectable()
export class AgarCdpUploadGuard implements CanActivate {
  constructor(private readonly uploads: AgarCdpUploadService) {}
  async canActivate(context: ExecutionContext) {
    const r = context.switchToHttp().getRequest<Request>();
    if (!r.auth) throw new ProblemException(401, 'unauthenticated', 'Требуется вход');
    requireCatalogContext(r.auth,r.header(CATALOG_DOWNLOAD_CONTEXT_HEADER));
    await this.uploads.authorize(r.auth.user, String(r.params.profileId), auditIp(r));
    return true;
  }
}
@ApiTags('AGAR/CDP')
@Controller('v1/profiles/:profileId/agar-cdp/files')
export class AgarCdpUploadController {
  constructor(private readonly uploads: AgarCdpUploadService) {}
  @Get(':fileId/state') @Can('imbc_records.edit') metadata(
    @Auth() a: AuthContext,
    @Param('profileId') p: string,
    @Param('fileId') id: string,
    @Req() r: Request,
  ) {
    return this.uploads.metadata(a.user, p, id, auditIp(r));
  }
  @Post()
  @HttpCode(201)
  @Can('imbc_records.edit')
  @UseGuards(AgarCdpUploadGuard)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } },
  })
  @UseInterceptors(uploadInterceptor())
  upload(
    @Auth() a: AuthContext,
    @Param('profileId') p: string,
    @UploadedFile() f: Express.Multer.File | undefined,
    @Req() r: Request,
  ) {
    return acceptUpload(f).then((accepted) => this.uploads.upload(a.user, p, accepted, auditIp(r)));
  }
}
