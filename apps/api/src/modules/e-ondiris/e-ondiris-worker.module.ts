import { Module } from '@nestjs/common';
import type pg from 'pg';
import { ENV, type Env } from '../../config/env.js';
import { PG_POOL } from '../../database/database.module.js';
import { EOndirisModule } from './e-ondiris.module.js';
import { EOndirisSnapshotStore } from './ingestion.js';
import { EOndirisProfileRefreshService } from './profile-refresh.service.js';
import { EOndirisRegistryFrontConnector } from './registry-front.connector.js';
import {
  DisabledEOndirisFeedConnector,
  EOndirisRegistryFeed,
  EOndirisWorker,
  eOndirisManufacturerBins,
} from './worker.js';

/**
 * Only imported by the worker process. API core imports no worker provider or scheduler.
 * E_ONDIRIS_ENABLED=true wires the real registry-front connector (EXT-02, owner decision 06.12.2026); one
 * connector instance serves the daily walk and the profile-created reads, so both share the request pace.
 */
@Module({
  imports: [EOndirisModule],
  providers: [
    {
      provide: EOndirisWorker,
      inject: [PG_POOL, ENV, EOndirisSnapshotStore, EOndirisProfileRefreshService],
      useFactory: (pool: pg.Pool, env: Env, store: EOndirisSnapshotStore, profiles: EOndirisProfileRefreshService) => {
        if (!env.E_ONDIRIS_ENABLED)
          return new EOndirisWorker(pool, new DisabledEOndirisFeedConnector(), store, profiles);
        const connector = new EOndirisRegistryFrontConnector({ baseUrl: env.E_ONDIRIS_BASE_URL });
        return new EOndirisWorker(
          pool,
          new EOndirisRegistryFeed(connector, () => eOndirisManufacturerBins(pool)),
          store,
          profiles,
          connector,
        );
      },
    },
  ],
  exports: [EOndirisWorker],
})
export class EOndirisWorkerModule {}
