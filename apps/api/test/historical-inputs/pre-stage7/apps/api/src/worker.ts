import 'reflect-metadata';
import { createServer } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { ENV, type Env } from './config/env.js';
import { WorkerModule } from './worker/worker.module.js';
import { FilePublicationReconciliationService } from './modules/site-survey/file-publication-reconciliation.service.js';

/**
 * Worker — тот же код и тот же образ, что и API, другая точка входа (PROCESS_ROLE=worker).
 * Выполняет задания pg-boss и расписания; наружу открыт только /health для оркестратора.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  const env = app.get<Env>(ENV);
  const publication = app.get(FilePublicationReconciliationService);

  createServer((req, res) => {
    const known = req.url === '/health/live' || req.url === '/health/ready';
    const ready = req.url !== '/health/ready' || publication.isReady();
    res.writeHead(!known ? 404 : ready ? 200 : 503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: !known ? 'not_found' : ready ? 'ok' : 'fail' }));
  }).listen(env.WORKER_HEALTH_PORT, '0.0.0.0');
}

void bootstrap();
