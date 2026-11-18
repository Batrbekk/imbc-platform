import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { auditIp } from '../../common/audit-ip.js';
import { parseOrThrow } from '../../common/problem.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import { ExportSubscriptionsService } from './export-subscriptions.service.js';

@ApiTags('Operator export subscriptions')
@Controller('v1/catalog/subscriptions')
export class ExportSubscriptionsController {
  constructor(private readonly subscriptions: ExportSubscriptionsService) {}

  @Get()
  @CanInClass('subscriptions.manage', 'd_operator')
  @Header('Cache-Control', 'private, no-store')
  list(@Auth() auth: AuthContext, @Query() input: unknown, @Req() request: Request) {
    return this.subscriptions.list(auth.user, input, auditIp(request));
  }

  @Post()
  @CanInClass('subscriptions.manage', 'd_operator')
  @Header('Cache-Control', 'private, no-store')
  create(@Auth() auth: AuthContext, @Body() input: unknown, @Req() request: Request) {
    return this.subscriptions.create(auth.user, input, auditIp(request));
  }

  @Patch(':id')
  @CanInClass('subscriptions.manage', 'd_operator')
  @Header('Cache-Control', 'private, no-store')
  change(@Auth() auth: AuthContext, @Param('id') id: string, @Body() input: unknown, @Req() request: Request) {
    return this.subscriptions.change(auth.user, parseOrThrow(z.uuid(), id), input, auditIp(request));
  }

  @Delete(':id')
  @CanInClass('subscriptions.manage', 'd_operator')
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  delete(@Auth() auth: AuthContext, @Param('id') id: string, @Query() input: unknown, @Req() request: Request) {
    return this.subscriptions.delete(auth.user, parseOrThrow(z.uuid(), id), input, auditIp(request));
  }

  @Get(':id/runs')
  @CanInClass('subscriptions.manage', 'd_operator')
  @Header('Cache-Control', 'private, no-store')
  runs(@Auth() auth: AuthContext, @Param('id') id: string, @Query() input: unknown, @Req() request: Request) {
    return this.subscriptions.runs(auth.user, parseOrThrow(z.uuid(), id), input, auditIp(request));
  }
}
