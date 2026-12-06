import { Inject, Injectable } from '@nestjs/common';
import type { PgBoss } from 'pg-boss';
import { QUEUE } from '../../infra/infra.module.js';
import { QUEUES, type EOndirisProfileReadJob } from '../../jobs/queues.js';
import type { QueueDb } from '../adata/adata.scheduler.js';

/**
 * MAN-25: the platform reads the manufacturer's BIN from e-Ondiris when the profile is created. The job is
 * committed in the caller's profile transaction; it carries only the profile id (the worker reads the BIN).
 * The API needs no e-Ondiris flag: with E_ONDIRIS_ENABLED=false the worker completes the job as disabled.
 */
@Injectable()
export class EOndirisReadScheduler {
  constructor(@Inject(QUEUE) private readonly queue: PgBoss) {}

  async requestInTransaction(queueDb: QueueDb, profileId: string): Promise<void> {
    const job: EOndirisProfileReadJob = { profileId };
    await this.queue.send(QUEUES.eOndirisProfileRead, job, { db: queueDb, singletonKey: profileId });
  }
}
