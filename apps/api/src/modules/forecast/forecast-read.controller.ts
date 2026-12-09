import { Controller, Get, Header, Query, Req, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { auditIp } from '../../common/audit-ip.js';
import type { AuthContext } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import {forecastWorkspaceQuerySchema} from '@imbc/contracts';
import {parseOrThrow, ProblemException} from '../../common/problem.js';
import {forecastSelectionPdf} from './selection-pdf.js';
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

  @Get('selection.pdf')
  @CanInClass('forecast.read','f_forecast')
  @Header('Cache-Control','private, no-store')
  async selection(@Auth() auth: AuthContext, @Query() raw: unknown, @Res({passthrough:true}) res: Response) {
    const q = parseOrThrow(forecastWorkspaceQuerySchema, raw);
    if (!q.editionId) throw new ProblemException(400,'forecast_edition_required','Missing edition');
    const load = (offset: number) => this.forecast.workspace(auth.user,{...q,offset,size:100,sort:'commodity',direction:'asc'});
    const first = await load(0);
    if (!first.total) throw new ProblemException(404,'empty_selection','No matching records');
    const stop = new AbortController();
    res.once('close', () => stop.abort());
    const pdf = forecastSelectionPdf(first,load,q.locale ?? auth.user.locale,stop.signal);
    return new StreamableFile(pdf,{type:'application/pdf',disposition:'inline; filename="forecast-selection.pdf"'});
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
