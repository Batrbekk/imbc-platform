import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit.service.js';
import { DatabaseModule } from '../../database/database.module.js';
import { ExpertForecastAdministrationController, ForecastAdministrationController } from './forecast-administration.controller.js';
import { ForecastPublicationService } from './forecast-publication.service.js';

@Module({
  imports: [DatabaseModule, AuditModule],
  // P1-10: the administrator's `/v1/admin/forecast/versions` (forecast.manage) and the SME's `/v1/imbc/forecast/versions`.
  controllers: [ForecastAdministrationController, ExpertForecastAdministrationController],
  providers: [ForecastPublicationService],
})
export class ForecastAdministrationModule {}
