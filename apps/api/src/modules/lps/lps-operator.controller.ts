import { Controller,Get,Param,Query,Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { LOCALES } from '@imbc/contracts';
import { auditIp } from '../../common/audit-ip.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth,Can } from '../auth/guards.js';
import { LpsOperatorService } from './lps-operator.service.js';
const localeQuery=z.strictObject({locale:z.enum(LOCALES).default('kk')});
@ApiTags('LPS operator')
@Controller('v1/lps/operator')
export class LpsOperatorController {
  constructor(private readonly lps:LpsOperatorService){}
  @Get('entries') @Can('lps.read')
  entries(@Auth() auth:AuthContext,@Req() req:Request,@Query() query:unknown){return this.lps.list({actor:auth.user,ip:auditIp(req)},query);}
  @Get('entries/:id') @Can('lps.read')
  entry(@Auth() auth:AuthContext,@Req() req:Request,@Param('id') id:string,@Query() query:unknown){return this.lps.entry({actor:auth.user,ip:auditIp(req)},id,localeQuery.parse(query).locale);}
  @Get('dashboard') @Can('lps.dashboard')
  dashboard(@Auth() auth:AuthContext,@Req() req:Request,@Query() query:unknown){return this.lps.dashboard({actor:auth.user,ip:auditIp(req)},query);}
  @Get('projects') @Can('lps.read')
  projects(@Auth() auth:AuthContext,@Req() req:Request,@Query() query:unknown){return this.lps.projects({actor:auth.user,ip:auditIp(req)},query);}
  @Get('projects/overview') @Can('lps.dashboard')
  projectOverview(@Auth() auth:AuthContext,@Req() req:Request,@Query() query:unknown){return this.lps.projectOverview({actor:auth.user,ip:auditIp(req)},query);}
  @Get('projects/:id/source-evidence') @Can('lps.read')
  projectEvidence(@Auth() auth:AuthContext,@Req() req:Request,@Param('id') id:string,@Query() query:unknown){return this.lps.projectEvidence({actor:auth.user,ip:auditIp(req)},id,query);}
  @Get('projects/:id') @Can('lps.read')
  project(@Auth() auth:AuthContext,@Req() req:Request,@Param('id') id:string,@Query() query:unknown){return this.lps.project({actor:auth.user,ip:auditIp(req)},id,localeQuery.parse(query).locale);}
}
