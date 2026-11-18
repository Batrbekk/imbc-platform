import { Body, Controller, Get, Header, Headers, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, Can } from '../auth/guards.js';
import { AgarRequestsService } from './agar-requests.service.js';

@ApiTags('AGAR requests')
@Controller('v1')
export class AgarRequestsController {
  constructor(private readonly agar: AgarRequestsService) {}

  @Get('profiles/own/agar-requests/:productLineIdentityId')
  @Can('tier.request')
  @Header('Cache-Control', 'private, no-store')
  eligibility(@Auth() auth: AuthContext, @Param('productLineIdentityId') product: string, @Query() query: unknown, @Req() req: Request) {
    return this.agar.eligibility(auth.user, product, query, auditIp(req));
  }

  @Post('profiles/own/agar-requests/:productLineIdentityId')
  @Can('tier.request')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  submit(@Auth() auth: AuthContext, @Param('productLineIdentityId') product: string, @Body() body: unknown,
    @Headers('idempotency-key') key: unknown, @Req() req: Request) {
    return this.agar.submit(auth.user, product, body, key, auditIp(req));
  }

  @Get('profiles/:profileId/agar-applicability/:productLineIdentityId')
  @Can('imbc_records.edit')
  @Header('Cache-Control', 'private, no-store')
  applicability(@Auth() auth: AuthContext, @Param('profileId') profile: string, @Param('productLineIdentityId') product: string,
    @Query() query: unknown, @Req() req: Request) {
    return this.agar.applicability(auth.user, profile, product, query, auditIp(req));
  }

  @Post('profiles/:profileId/agar-applicability/:productLineIdentityId')
  @Can('imbc_records.edit')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  decide(@Auth() auth: AuthContext, @Param('profileId') profile: string, @Param('productLineIdentityId') product: string,
    @Body() body: unknown, @Req() req: Request) {
    return this.agar.decide(auth.user, profile, product, body, auditIp(req));
  }

  @Get('imbc/agar-requests')
  @Can('imbc_records.read')
  @Header('Cache-Control', 'private, no-store')
  inbox(@Auth() auth: AuthContext, @Query() query: unknown, @Req() req: Request) {
    return this.agar.inbox(auth.user, query, auditIp(req));
  }
}
