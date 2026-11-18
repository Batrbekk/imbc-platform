import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { HTTP_PREFIX } from './common/http.js';
import { createOpenApiDocument } from './common/openapi.js';
import { DEFAULT_SESSION_COOKIE_NAME } from './config/env.js';

// Discover the real controller metadata without instantiating application
// services or starting lifecycle hooks, network listeners, or a worker.
const app = await NestFactory.create(AppModule, { preview: true, logger: false, abortOnError: false });
app.setGlobalPrefix(HTTP_PREFIX);
process.stdout.write(`${JSON.stringify(createOpenApiDocument(app, DEFAULT_SESSION_COOKIE_NAME), null, 2)}\n`);
