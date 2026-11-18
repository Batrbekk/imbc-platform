import { ndaVersionListQuerySchema, ndaVersionNumberParam, publishNdaVersionInputSchema } from '@imbc/contracts';
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import { parseOrThrow } from '../../common/problem.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, Can } from '../auth/guards.js';
import { NdaPublicationService } from './nda-publication.service.js';

@ApiTags('NDA')
@Controller('v1/admin/nda/versions')
@Can('forecast.manage')
export class NdaPublicationController {
  constructor(private readonly nda: NdaPublicationService) {}

  @Get()
  list(@Auth() auth: AuthContext, @Query() query: unknown, @Req() req: Request) {
    return this.nda.list(auth.user, parseOrThrow(ndaVersionListQuerySchema, query).beforeVersion, auditIp(req));
  }

  @Get(':versionNumber')
  detail(@Auth() auth: AuthContext, @Param('versionNumber') version: string, @Req() req: Request) {
    return this.nda.detail(auth.user, parseOrThrow(ndaVersionNumberParam, version), auditIp(req));
  }

  @Post()
  @HttpCode(201)
  publish(@Auth() auth: AuthContext, @Body() body: unknown, @Req() req: Request) {
    return this.nda.publish(auth.user, parseOrThrow(publishNdaVersionInputSchema, body), auditIp(req));
  }
}
