import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit.service.js';
import { DatabaseModule } from '../../database/database.module.js';
import { ExpertForecastAdministrationController } from './forecast-administration.controller.js';
import { ForecastPublicationService } from './forecast-publication.service.js';

@Module({
  imports: [DatabaseModule, AuditModule],
  controllers: [ExpertForecastAdministrationController],
  providers: [ForecastPublicationService],
})
export class ForecastAdministrationModule {}
