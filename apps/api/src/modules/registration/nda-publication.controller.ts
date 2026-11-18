import { ndaAdminScopeHeaders, ndaAdminScopeSchema, ndaVersionListQuerySchema, ndaVersionNumberParam, publishNdaVersionInputSchema } from '@imbc/contracts';
import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import { parseOrThrow } from '../../common/problem.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, Can } from '../auth/guards.js';
import { NdaPublicationService } from './nda-publication.service.js';

function expectedScope(req: Request) {
  const accountId = req.header(ndaAdminScopeHeaders.account);
  const organizationId = req.header(ndaAdminScopeHeaders.organization);
  return accountId === undefined && organizationId === undefined
    ? undefined : parseOrThrow(ndaAdminScopeSchema, { accountId, organizationId });
}

@ApiTags('NDA')
@ApiHeader({ name: ndaAdminScopeHeaders.account, required: false, description: 'Expected user ID. Send with the expected organization ID.' })
@ApiHeader({ name: ndaAdminScopeHeaders.organization, required: false, description: 'Expected organization ID. Send with the expected user ID.' })
@Controller('v1/admin/nda/versions')
@Can('forecast.manage')
export class NdaPublicationController {
  constructor(private readonly nda: NdaPublicationService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Auth() auth: AuthContext, @Query() query: unknown, @Req() req: Request) {
    return this.nda.list(auth.user, parseOrThrow(ndaVersionListQuerySchema, query).beforeVersion, auditIp(req), expectedScope(req));
  }

  @Get(':versionNumber')
  @Header('Cache-Control', 'private, no-store')
  detail(@Auth() auth: AuthContext, @Param('versionNumber') version: string, @Req() req: Request) {
    return this.nda.detail(auth.user, parseOrThrow(ndaVersionNumberParam, version), auditIp(req), expectedScope(req));
  }

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'private, no-store')
  publish(@Auth() auth: AuthContext, @Body() body: unknown, @Req() req: Request) {
    return this.nda.publish(auth.user, parseOrThrow(publishNdaVersionInputSchema, body), auditIp(req), expectedScope(req));
  }
}

@ApiTags('NDA')
@ApiHeader({ name: ndaAdminScopeHeaders.account, required: false, description: 'Expected user ID. Send with the expected organization ID.' })
@ApiHeader({ name: ndaAdminScopeHeaders.organization, required: false, description: 'Expected organization ID. Send with the expected user ID.' })
@Controller('v1/imbc/nda/versions')
@Can('forecast.read')
export class NdaDirectorController {
  constructor(private readonly nda: NdaPublicationService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Auth() auth: AuthContext, @Query() query: unknown, @Req() req: Request) {
    return this.nda.list(auth.user, parseOrThrow(ndaVersionListQuerySchema, query).beforeVersion, auditIp(req), expectedScope(req), 'director');
  }

  @Get(':versionNumber')
  @Header('Cache-Control', 'private, no-store')
  detail(@Auth() auth: AuthContext, @Param('versionNumber') version: string, @Req() req: Request) {
    return this.nda.detail(auth.user, parseOrThrow(ndaVersionNumberParam, version), auditIp(req), expectedScope(req), 'director');
  }
}
