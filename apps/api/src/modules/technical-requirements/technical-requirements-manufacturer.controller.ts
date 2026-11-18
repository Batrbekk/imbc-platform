import { Controller, Get, Header, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import { ManufacturerTechnicalRequirementsService } from './technical-requirements-manufacturer.service.js';

@ApiTags('Manufacturer technical requirements')
@Controller('v1/technical-requirements')
export class ManufacturerTechnicalRequirementsController {
  constructor(private readonly requirements: ManufacturerTechnicalRequirementsService) {}

  @Get()
  @CanInClass('forecast.read', 'f_forecast')
  @Header('Cache-Control', 'private, no-store')
  list(@Auth() auth: AuthContext, @Query() query: unknown, @Req() req: Request) {
    return this.requirements.list(auth.user, query, auditIp(req));
  }
}
