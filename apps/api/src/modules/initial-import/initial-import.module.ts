import { Module } from '@nestjs/common';
import { InitialImportController } from './initial-import.controller.js';
import { InitialImportService } from './initial-import.service.js';
import { PdfMappingService } from './pdf-mapping.service.js';
@Module({
  controllers: [InitialImportController],
  providers: [InitialImportService, PdfMappingService],
  exports: [InitialImportService, PdfMappingService],
})
export class InitialImportModule {}
