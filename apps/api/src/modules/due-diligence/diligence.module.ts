import { PortalDiligenceContext, PortalDiligenceController, PortalDiligenceTasksController } from './portal-diligence.controller.js';
import { PortalDiligenceService } from './portal-diligence.service.js';
import { Module } from '@nestjs/common';
import { DiligenceController } from './diligence.controller.js';
import { DiligenceService } from './diligence.service.js';
@Module({ controllers: [DiligenceController, PortalDiligenceController, PortalDiligenceTasksController], providers: [DiligenceService, PortalDiligenceContext, PortalDiligenceService], exports: [DiligenceService] })
export class DiligenceModule {}
