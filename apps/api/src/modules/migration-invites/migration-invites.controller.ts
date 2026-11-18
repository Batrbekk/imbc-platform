import { Controller, Get, Header, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { parseOrThrow } from '../../common/problem.js';
import { Auth, Can } from '../auth/guards.js';
import type { AuthContext } from '../auth/auth.types.js';
import { MigrationInvitesService } from './migration-invites.service.js';
@Controller('v1/admin/migration-invitations')
export class MigrationInvitesController {
  constructor(private readonly invites:MigrationInvitesService) {}
  @Get() @Can('migration.invite') @Header('Cache-Control','no-store')
  currentBatch(@Auth() auth:AuthContext) {return this.invites.currentBatch(auth.user);}
  @Get(':batchId') @Can('migration.invite')
  @Header('Cache-Control','no-store')
  plan(@Auth() auth:AuthContext,@Param('batchId') batch:string) {return this.invites.plan(auth.user,parseOrThrow(z.uuid(),batch));}
  @Post(':batchId') @Can('migration.invite')
  @Header('Cache-Control','no-store')
  start(@Auth() auth:AuthContext,@Param('batchId') batch:string) {return this.invites.start(auth.user,parseOrThrow(z.uuid(),batch));}
}
