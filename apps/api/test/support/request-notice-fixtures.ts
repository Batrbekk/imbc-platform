import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { imbcRequestOwnSchema, operatorRequestOwnSchema } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { AuditService } from '../../src/common/audit.service.js';
import * as schema from '../../src/database/schema/index.js';
import type { AuthUser } from '../../src/modules/auth/auth.types.js';
import { OperatorRequestsService } from '../../src/modules/operator-requests/operator-requests.service.js';
import { notifyJobSchema } from '../../src/notifications/enqueue.js';
import { seedSubmissionProfile } from './profile-submit.js';
import { createVerifiedFixtureWorkflow } from './verified-fixture.js';

export function requestFixtureActor(
  account: Pick<typeof schema.userAccounts.$inferSelect, 'id' | 'organizationId' | 'email' | 'role' | 'locale'>,
  organizationType: AuthUser['organizationType'],
): AuthUser {
  const { id, organizationId, email, role, locale } = account;
  return { id, organizationId, email, role, locale, organizationType, fullName: null };
}

function requests(pool: pg.Pool, boss: PgBoss) {
  return new OperatorRequestsService(pool, new AuditService(drizzle(pool, { schema, casing: 'snake_case' })), boss);
}

async function queuedNotice(pool: pg.Pool, requestId: string, rule: 'NOT-08' | 'NOT-13') {
  const { rows } = await pool.query<{ id: string; data: unknown }>(
    `select j.id,j.data from pgboss_auth_test.job j
      join request_notification_outbox n on n.event_key=j.data->>'eventKey' and n.rule=$2
      join request_operation o on o.id=n.operation_id
      where j.name='notify' and j.data->>'rule'=$2 and coalesce(o.imbc_request_id,o.operator_request_id)=$1`,
    [requestId, rule],
  );
  if (rows.length !== 1) throw new Error('Expected one queued immutable request notice');
  return { id: rows[0]!.id, job: notifyJobSchema.parse(rows[0]!.data) };
}

export async function recordImbcAnswer(pool: pg.Pool, boss: PgBoss, operator: AuthUser, expert: AuthUser) {
  const service = requests(pool, boss);
  const created = imbcRequestOwnSchema.parse(await service.create(
    operator,
    'imbc_request',
    { subject: 'Fixture question', message: 'Fixture request text', profileId: null },
    randomUUID(),
  ));
  const reply = 'Fixture answer from IMBC';
  await service.answer(expert, 'imbc_request', created.id, { expectedUpdatedAt: created.updatedAt, reply }, randomUUID());
  return { ...(await queuedNotice(pool, created.id, 'NOT-08')), reply };
}

export async function recordManufacturerRequest(pool: pg.Pool, operator: AuthUser) {
  const graph = await seedSubmissionProfile(pool);
  const workflow = await createVerifiedFixtureWorkflow(pool);
  try {
    await workflow.verify(graph);
    await workflow.green(graph);
    const request = operatorRequestOwnSchema.parse(await requests(pool, workflow.boss).create(
      operator,
      'operator_request',
      { sectionKind: 'products', freeText: 'Fixture manufacturer request' },
      randomUUID(),
      graph.profile,
    ));
    return { ...(await queuedNotice(pool, request.id, 'NOT-13')), graph };
  } finally {
    await workflow.close();
  }
}
