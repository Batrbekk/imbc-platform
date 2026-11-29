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
    return request.query.layout === 'workspace' ? this.forecast.workspace(auth.user,query,auditIp(request)) : this.forecast.list(auth.user, query, auditIp(request));
  }

  @Get('workspace-values')
  @CanInClass('forecast.read','f_forecast')
  @Header('Cache-Control','private, no-store')
  values(@Auth() auth:AuthContext,@Query() query:unknown,@Req() req:Request){
    return this.forecast.workspaceValues(auth.user,query,auditIp(req));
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

@ApiTags('Published IMBC staff demand forecast')
@Controller('v1/imbc/forecast')
export class StaffForecastController {
  constructor(private readonly forecast: ManufacturerForecastService) {}

  @Get()
  @CanInClass('forecast.read', 'f_forecast')
  @Header('Cache-Control', 'private, no-store')
  list(@Auth() auth: AuthContext, @Query() query: unknown, @Req() request: Request) {
    return request.query.layout === 'workspace' ? this.forecast.workspace(auth.user,query,auditIp(request),'staff') : this.forecast.list(auth.user, query, auditIp(request), 'staff');
  }

  @Get('workspace-values')
  @CanInClass('forecast.read','f_forecast')
  @Header('Cache-Control','private, no-store')
  values(@Auth() auth:AuthContext,@Query() query:unknown,@Req() req:Request){
    return this.forecast.workspaceValues(auth.user,query,auditIp(req),'staff');
  }

  @Get('options')
  @CanInClass('forecast.read', 'f_forecast')
  @Header('Cache-Control', 'private, no-store')
  options(@Auth() auth: AuthContext, @Query() query: unknown, @Req() request: Request) {
    return this.forecast.options(auth.user, query, auditIp(request), 'staff');
  }
}
