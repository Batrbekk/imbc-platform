import { Controller, Get, Header, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import { ManufacturerForecastService } from './forecast-read.service.js';

@ApiTags('Manufacturer demand forecast')
@Controller('v1/forecast')
export class ManufacturerForecastController {
  constructor(private readonly forecast: ManufacturerForecastService) {}

  @Get()
  @CanInClass('forecast.read', 'f_forecast')
  @Header('Cache-Control', 'private, no-store')
  list(
    @Auth() auth: AuthContext,
    @Query() query: unknown,
    @Req() request: Request,
  ) {
    return this.forecast.list(auth.user, query, auditIp(request));
  }

  @Get('options')
  @CanInClass('forecast.read', 'f_forecast')
  @Header('Cache-Control', 'private, no-store')
  options(
    @Auth() auth: AuthContext,
    @Query() query: unknown,
    @Req() request: Request,
  ) {
    return this.forecast.options(auth.user, query, auditIp(request));
  }
}

@ApiTags('IMBC director demand forecast')
@Controller('v1/imbc/forecast')
export class DirectorForecastController {
  constructor(private readonly forecast: ManufacturerForecastService) {}

  @Get()
  @CanInClass('forecast.read', 'f_forecast')
  @Header('Cache-Control', 'private, no-store')
  list(@Auth() auth: AuthContext, @Query() query: unknown, @Req() request: Request) {
    return this.forecast.list(auth.user, query, auditIp(request), 'director');
  }

  @Get('options')
  @CanInClass('forecast.read', 'f_forecast')
  @Header('Cache-Control', 'private, no-store')
  options(@Auth() auth: AuthContext, @Query() query: unknown, @Req() request: Request) {
    return this.forecast.options(auth.user, query, auditIp(request), 'director');
  }
}
