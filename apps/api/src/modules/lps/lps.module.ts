import { LpsObserverProjectsService } from './lps-observer-projects.service.js';
import { LpsOperatorService } from './lps-operator.service.js';
import { LpsObserverProjectsController,LpsDirectorProjectsController,LpsAdministratorProjectsController,LpsExpertProjectsController } from './lps-role-projects.controller.js';
import { Module } from '@nestjs/common';
import { LpsController } from './lps.controller.js';
import { LpsService } from './lps.service.js';
@Module({ controllers: [LpsController,LpsObserverProjectsController,LpsDirectorProjectsController,LpsAdministratorProjectsController,LpsExpertProjectsController], providers: [LpsService,LpsOperatorService,LpsObserverProjectsService], exports: [LpsService] })
export class LpsModule {}
