import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Logger } from '@nestjs/common';
import type { Locale } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import nodemailer, { type SendMailOptions } from 'nodemailer';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import type { Env } from '../src/config/env.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import { applyMigrations } from '../src/database/migrator.js';
import * as schema from '../src/database/schema/index.js';
import { QUEUES } from '../src/jobs/queues.js';
import { MailService } from '../src/mail/mail.service.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { SessionService } from '../src/modules/auth/session.service.js';
import { ExportSubscriptionsService } from '../src/modules/catalog/export-subscriptions.service.js';
import { reconcileLegacyFileStorage } from '../src/modules/files/file-storage-reconciliation.js';
import { retireLegacyFileQueues } from '../src/modules/files/legacy-file-queues.js';
import { AccountInactivityJob } from '../src/worker/account-inactivity.job.js';
import { ExportSubscriptionWarningJob } from '../src/worker/export-subscription-warning.job.js';
import { absentLegacyFixtureProcesses, MissingLegacyFixtureStorage } from './support/absent-file-cutover-fixture.js';
import { openTestPool, resetDatabase } from './support/database.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { assertNativeMailpit } from './support/native-cohort.js';

const migrations = fileURLToPath(new URL('../drizzle', import.meta.url));
const warning = '0057_export_subscription_pause_warning';
const signInAnchor = '2026-01-31T00:00:00.654321+05:00';
const firstWarningAt = '2026-04-15T19:00:00.000000Z';
const expected = (u: AuthUser) => ({ expectedAccountId: u.id, expectedOrganizationId: u.organizationId });

describe.skipIf(!process.env.TEST_DATABASE_URL)('export subscription inactivity warning (NOT-17/26/35)', () => {
  it('warns once per current owner cycle exactly fourteen Almaty calendar days before the account becomes inactive', async () => {
    const smtp = assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_SMTP_URL, 'smtp');
    const preview = assertNativeMailpit(process.env.SURVEY_NOTICE_TEST_MAILPIT_URL, 'http');
    const owner = openTestPool();
    const role = `subscription_warning_${randomUUID().replaceAll('-', '')}`;
    const quotedRole = pg.escapeIdentifier(role);
    let roleCreated = false;
    let runtime: pg.Pool | undefined;
    let boss: PgBoss | undefined;
    let transport: ReturnType<typeof nodemailer.createTransport> | undefined;
    const noFixtureDetails = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      await resetDatabase(owner);
      const apply = (untilTag: string) => applyMigrations(owner, migrations, undefined, { untilTag });
      await apply('0032_file_cutover_prepare');
      const drain = absentLegacyFixtureProcesses(owner);
      await retireLegacyFileQueues(owner, 'pgboss_auth_test', drain);
      await reconcileLegacyFileStorage(owner, new MissingLegacyFixtureStorage(), {
        filesBucket: 'subscription-warning-fixture-files',
        legacyBucket: 'subscription-warning-fixture-legacy',
        drain,
      });
      const journal = JSON.parse(await readFile(`${migrations}/meta/_journal.json`, 'utf8')) as {
        entries: { idx: number; tag: string }[];
      };
      const previous = journal.entries.find((entry) => entry.idx === 56)?.tag;
      if (!previous) throw new Error('Expected the exact preceding migration in the journal');
      await apply(previous);
      const history = () => owner.query<{ hash: string }>('select hash from drizzle.__drizzle_migrations order by id');
      const prefix = (await history()).rows;
      expect(prefix).toHaveLength(57);
      await apply(warning);
      expect((await history()).rows).toEqual([
        ...prefix,
        {
          hash: createHash('sha256')
            .update(await readFile(`${migrations}/${warning}.sql`))
            .digest('hex'),
        },
      ]);
      // Only the owned migration-user replacement of the common database clock can select this synthetic date.
      await owner.query(`create table warning_fixture_clock(at timestamptz not null);
        insert into warning_fixture_clock(at) values('2026-04-15T18:59:59.999999Z');
        create or replace function quarterly_clock() returns timestamptz language sql volatile
        security definer set search_path=pg_catalog,public as $$ select at from warning_fixture_clock $$`);
      const time = (at: string) => owner.query('update warning_fixture_clock set at=$1::timestamptz', [at]);
      const password = randomUUID();
      await owner.query(`create role ${quotedRole} login password ${pg.escapeLiteral(password)}`);
      roleCreated = true;
      await applyAppRoleGrants(owner, role);
      await owner.query(`revoke all on warning_fixture_clock from ${quotedRole}`);
      const url = new URL(process.env.TEST_DATABASE_URL!);
      url.username = role;
      url.password = password;
      const app = (runtime = new pg.Pool({ connectionString: url.href, max: 5 }));
      const db = drizzle(app, { schema, casing: 'snake_case' });
      const env = {
        MAIL_FROM: 'imbc@subscription-warning.local',
        PUBLIC_URL: 'http://imbc-subscription.local',
        SMTP_URL: smtp,
      } as Env;
      transport = nodemailer.createTransport(smtp);
      const worker = new ExportSubscriptionWarningJob(db, env, new MailService(transport, env, db));
      const audit = new AuditService(db);
      const manage = new ExportSubscriptionsService(db, audit);
      const org = (
        await owner.query<{ id: string }>(
          "insert into organizations(type,name) values('operator','Synthetic warning operator') returning id",
        )
      ).rows[0]!.id;
      async function user(
        label: string,
        locale: Locale = 'en',
        anchor: string | null = signInAnchor,
        credentials: string | null = null,
        created = '2025-08-01T00:00:00Z',
      ): Promise<AuthUser> {
        const email = `${label}@subscription-warning.local`;
        const { rows } = await owner.query<{ id: string }>(
          `insert into user_accounts(organization_id,role,state,email,locale,created_at,last_sign_in_at,credentials_changed_at)
          values($1,'operator','active',$2,$3,$6::timestamptz,$4::timestamptz,$5::timestamptz) returning id`,
          [org, email, locale, anchor, credentials, created],
        );
        return {
          id: rows[0]!.id,
          organizationId: org,
          organizationType: 'operator',
          role: 'operator',
          email,
          locale,
          fullName: null,
        };
      }
      const create = (account: AuthUser, name: string) =>
        manage.create(
          account,
          { ...expected(account), operationId: randomUUID(), name, format: 'csv', period: 'daily', filters: {} },
          null,
        );
      const messages = async () =>
        (await (await fetch(`${preview}/api/v1/messages`)).json()) as {
          messages: { ID: string; To: { Address: string }[]; Attachments: number; Subject: string }[];
        };
      const candidates = () =>
        app.query<{ account_id: string; organization_id: string; cycle_anchor: string }>(
          'select * from export_subscription_warning_candidates(false,null,null,100)',
        );
      const subscriber = await user('current-owner');
      const second = await user('subscriber-kk', 'kk');
      const third = await user('subscriber-ru', 'ru');
      const paused = await user('already-paused');
      const deleted = await user('already-deleted');
      const noSubscription = await user('no-subscription');
      const blocked = await user('blocked');
      const passwordChanged = await user('changed-password', 'en', signInAnchor, '2026-03-17T00:13:00Z');
      const loggingIn = await user('signing-in');
      const expiredWindow = await user('past-window', 'en', '2026-01-28T09:00:00Z');
      const s1 = await create(subscriber, 'First search');
      const s2 = await create(subscriber, 'Second search');
      const s3 = await create(second, 'Kazakh search');
      await create(third, 'Russian search');
      await create(blocked, 'Blocked search');
      await create(passwordChanged, 'Renewed password search');
      await create(loggingIn, 'Signing in now');
      await create(expiredWindow, 'Missed exact day');
      const pausedSearch = await create(paused, 'Paused search');
      const deletedSearch = await create(deleted, 'Deleted search');
      await manage.change(paused, pausedSearch.id, { ...expected(paused), state: 'paused' }, null);
      await manage.delete(deleted, deletedSearch.id, expected(deleted), null);
      await owner.query("update user_accounts set state='blocked' where id=$1", [blocked.id]);
      expect(await worker.run()).toEqual({ sent: 0, failed: 0 });
      await time(firstWarningAt);
      await owner.query("update notification_rule set enabled=false where code='NOT-17'");
      expect((await candidates()).rows).toHaveLength(0);
      await owner.query("update notification_rule set enabled=true where code='NOT-17'");
      expect((await candidates()).rows.map((row) => row.account_id).sort()).toEqual(
        [subscriber.id, second.id, third.id, loggingIn.id].sort(),
      );
      const pending = (await candidates()).rows.find((row) => row.account_id === loggingIn.id)!;
      const argsForWarning = [pending.account_id, pending.organization_id, pending.cycle_anchor];
      await owner.query(
        "update policy_rule set effect='deny' where role='operator' and action='catalog.export' and effect='allow'",
      );
      expect((await candidates()).rows).toHaveLength(0);
      expect(
        (await app.query('select * from export_subscription_warning_open($1,$2,$3)', argsForWarning)).rowCount,
      ).toBe(0);
      await owner.query(
        "update policy_rule set effect='allow' where role='operator' and action='catalog.export' and effect='deny'",
      );

      const blocker = await app.connect();
      let waiting: Promise<pg.QueryResult> | undefined;
      try {
        await blocker.query('begin');
        const auth = new SessionService(drizzle(blocker, { schema, casing: 'snake_case' }) as unknown as Database, env);
        expect((await auth.markSignedIn(loggingIn.id, `synthetic-${randomUUID()}`))?.id).toBe(loggingIn.id);
        waiting = app.query('select * from export_subscription_warning_open($1,$2,$3)', [
          pending.account_id,
          pending.organization_id,
          pending.cycle_anchor,
        ]);
        const observed = await Promise.race([waiting.then(() => false), delay(35, true)]);
        expect(observed).toBe(true);
        await blocker.query('commit');
        expect((await waiting).rowCount).toBe(0);
      } finally {
        await blocker.query('rollback');
        await waiting?.catch(() => undefined);
        blocker.release();
      }
      await expect(app.query('select * from export_subscription_pause_warning')).rejects.toMatchObject({
        code: '42501',
      });
      await expect(app.query('select * from warning_fixture_clock')).rejects.toMatchObject({ code: '42501' });
      const alternateEmail = 'updated-owner@subscription-warning.local';
      await owner.query('update user_accounts set email=$1 where id=$2', [alternateEmail, subscriber.id]);
      const [runA, runB] = await Promise.all([worker.run(), worker.run()]);
      expect(runA.sent + runB.sent).toBe(3);
      expect(runA.failed + runB.failed).toBe(0);
      const delivered = (await messages()).messages;
      expect(delivered.map((message) => message.To[0]!.Address).sort()).toEqual(
        [alternateEmail, second.email, third.email].sort(),
      );
      expect(delivered.map((message) => message.Subject).sort()).toEqual(
        [
          'Your export subscriptions will pause',
          'Экспорт жазылымдарыңыз уақытша тоқтатылады',
          'Ваши подписки на выгрузки будут приостановлены',
        ].sort(),
      );
      expect(delivered.every((message) => message.Attachments === 0 && message.To.length === 1)).toBe(true);
      const detail = (await (
        await fetch(
          `${preview}/api/v1/message/${delivered.find((message) => message.To[0]!.Address === alternateEmail)!.ID}`,
        )
      ).json()) as { Text: string };
      expect(detail.Text).toContain('30 April 2026');
      expect(detail.Text).toContain('http://imbc-subscription.local/catalog/subscriptions');
      await owner.query('update user_accounts set email=$1 where id=$2', [subscriber.email, subscriber.id]);
      expect(await worker.run()).toEqual({ sent: 0, failed: 0 });
      const invalid = [] as string[];
      for (let i = 0; i < 20; i++) {
        const old = await user(`recipient-${i}`);
        await create(old, `Retry ${i}`);
        await owner.query('update user_accounts set email=$1 where id=$2', [`legacy-recipient-${i}.local`, old.id]);
        invalid.push(old.id);
      }
      // The first page is full of bad addresses after the already handled owner. One new owner still advances.
      const afterWarning = await user('first-sign-in-pending', 'en', null, null, '2026-01-30T19:00:00.654322Z');
      await create(afterWarning, 'Independent warning');
      const healthy = await user('healthy-after-retry');
      await create(healthy, 'Healthy search');
      const later = await worker.run();
      expect(later).toEqual({ sent: 2, failed: 20 });
      const deferred = (
        await owner.query(
          `select count(*)::int n from export_subscription_pause_warning
        where account_id=any($1::uuid[]) and sent_at is null and next_attempt_at=quarterly_clock()+interval '5 minutes'`,
          [invalid],
        )
      ).rows[0]?.n;
      expect(deferred).toBe(20);
      expect(await worker.run()).toEqual({ sent: 0, failed: 0 });
      expect((await messages()).messages).toHaveLength(5);
      const retry = await user('healthy-after-transport-recovery');
      await create(retry, 'Retried SMTP');
      const failedTransport = {
        sendMail: async () => {
          throw new Error('synthetic pre-acceptance transport failure');
        },
      };
      const failing = new ExportSubscriptionWarningJob(db, env, new MailService(failedTransport as never, env, db));
      expect(await failing.run()).toEqual({ sent: 0, failed: 1 });
      expect(
        (await owner.query("select 1 from notification where rule_code='NOT-17' and user_account_id=$1", [retry.id]))
          .rowCount,
      ).toBe(0);
      expect((await messages()).messages).toHaveLength(5);
      await owner.query("update user_accounts set last_sign_in_at='2026-04-16T00:10:00Z' where id=any($1::uuid[])", [
        invalid,
      ]);
      await time('2026-04-15T19:05:00Z');
      expect(await worker.run()).toEqual({ sent: 1, failed: 0 });
      await time('2026-04-16T19:00:00Z');
      expect(await worker.run()).toEqual({ sent: 0, failed: 0 });
      boss = new PgBoss({ connectionString: process.env.TEST_DATABASE_URL!, schema: 'pgboss_auth_test' });
      await boss.start();
      await boss.createQueue(QUEUES.inactivityReset);
      await new AccountInactivityJob(owner, boss, audit).run(new Date('2026-04-29T19:00:00Z'));
      expect(
        (
          await owner.query('select paused_reason from export_subscriptions where id=any($1::uuid[]) order by id', [
            [s1.id, s2.id, s3.id],
          ])
        ).rows,
      ).toEqual(Array.from({ length: 3 }, () => ({ paused_reason: 'inactive_account' })));
      expect((await owner.query('select state from user_accounts where id=$1', [loggingIn.id])).rows[0]?.state).toBe(
        'active',
      );
      expect(
        (
          await owner.query(
            `select count(*)::int n from pgboss_auth_test.job
        where name=$1 and data->>'accountId'=$2`,
            [QUEUES.inactivityReset, subscriber.id],
          )
        ).rows[0]?.n,
      ).toBe(1);
      await time('2026-04-29T19:00:00Z');
      expect(await worker.run()).toEqual({ sent: 0, failed: 0 });
      expect((await messages()).messages).toHaveLength(6);
      const journals = (
        await owner.query(`select user_account_id from notification
        where rule_code='NOT-17' order by user_account_id`)
      ).rows.map((row) => row.user_account_id);
      expect(journals.sort()).toEqual(
        [subscriber.id, second.id, third.id, afterWarning.id, healthy.id, retry.id].sort(),
      );
      expect(journals).not.toContain(noSubscription.id);

      // Five minute cooldown × the real 60-item capacity: older retries become due exactly when
      // the new owner would first be reached. A UUID-only cursor that restarts each tick stalls here.
      const stormAnchor = '2026-05-01T05:00:00Z'; // August 1 cutoff, July 18 warning in Almaty.
      const failingOwners: string[] = [];
      for (let i = 0; i < 300; i++) {
        const account = await user(`storm-old-${i}`, 'en', stormAnchor);
        await create(account, `Old warning ${i}`);
        failingOwners.push(account.id);
      }
      const firstHealthy = await user('storm-healthy-1', 'en', stormAnchor);
      await create(firstHealthy, 'Healthy after full retry cycle');
      expect(
        (
          await owner.query(
            `select count(*)::int as n from user_accounts
        where id=any($1::uuid[]) and id<$2::uuid`,
            [failingOwners, firstHealthy.id],
          )
        ).rows[0]?.n,
      ).toBe(300);
      const existingSmtp = transport;
      let recoveredEmail: string | undefined;
      let recipientRecovered = false;
      const selectiveTransport = {
        sendMail: (options: SendMailOptions) => {
          expect(String(options.to)).toMatch(/@subscription-warning\.local$/);
          if (
            String(options.to).startsWith('storm-old-') ||
            (String(options.to) === recoveredEmail && !recipientRecovered)
          )
            throw new Error('synthetic failure before SMTP acceptance');
          return existingSmtp.sendMail(options);
        },
      };
      const storm = new ExportSubscriptionWarningJob(db, env, new MailService(selectiveTransport as never, env, db));
      const stormTick = (i: number) => time(new Date(Date.parse('2026-07-18T01:00:00Z') + i * 60_000).toISOString());
      for (let i = 0; i < 5; i++) {
        await stormTick(i);
        expect(await storm.run()).toEqual({ sent: 0, failed: 60 });
      }
      expect(
        (
          await owner.query(
            `select count(*)::int as n from export_subscription_pause_warning
        where account_id=any($1::uuid[]) and sent_at is null and next_attempt_at is not null`,
            [failingOwners],
          )
        ).rows[0]?.n,
      ).toBe(300);
      await stormTick(5);
      expect(await storm.run()).toEqual({ sent: 1, failed: 59 });
      expect((await messages()).messages.map((message) => message.To[0]!.Address)).toContain(firstHealthy.email);
      const recovered = await user('storm-recovered', 'en', stormAnchor);
      await create(recovered, 'Previously deferred but deliverable');
      recoveredEmail = recovered.email;
      await stormTick(6);
      expect(await storm.run()).toEqual({ sent: 0, failed: 60 });
      expect(
        (
          await owner.query(
            `select next_attempt_at is not null as deferred, sent_at is null as waiting
        from export_subscription_pause_warning where account_id=$1`,
            [recovered.id],
          )
        ).rows[0],
      ).toEqual({ deferred: true, waiting: true });
      recipientRecovered = true;
      for (let i = 7; i < 10; i++) {
        await stormTick(i);
        expect(await storm.run()).toEqual({ sent: 0, failed: 60 });
      }
      const secondHealthy = await user('storm-healthy-2', 'en', stormAnchor);
      await create(secondHealthy, 'Healthy during the second retry cycle');
      await stormTick(10);
      expect(await storm.run()).toEqual({ sent: 1, failed: 59 });
      let recoveryDeliveries = 0;
      for (let i = 11; i < 13; i++) {
        await stormTick(i);
        const result = await storm.run();
        expect(result.sent + result.failed).toBe(60);
        recoveryDeliveries += result.sent;
      }
      expect(recoveryDeliveries).toBe(1);
      const finalMailbox = (await messages()).messages;
      expect(finalMailbox).toHaveLength(9);
      expect(finalMailbox.filter((message) => message.To[0]!.Address === secondHealthy.email)).toHaveLength(1);
      expect(finalMailbox.filter((message) => message.To[0]!.Address === recovered.email)).toHaveLength(1);
      expect(finalMailbox.some((message) => message.To[0]!.Address.startsWith('storm-old-'))).toBe(false);
      expect(
        (
          await owner.query(
            `select count(*)::int as n from notification
        where rule_code='NOT-17' and user_account_id=any($1::uuid[])`,
            [failingOwners],
          )
        ).rows[0]?.n,
      ).toBe(0);
      writeNativeArtifact(
        'subscription-warning.json',
        JSON.stringify(
          {
            previousJournalCount: prefix.length,
            syntheticLocales: ['en', 'kk', 'ru'],
            warningAtAlmatyMidnight: true,
            calendarMonthEndClamps: true,
            fallsBackToCreationWhenNeverSignedIn: true,
            oneWarningAcrossTwoSubscriptionsAndEmailChange: true,
            concurrentSignInWins: true,
            disabledRuleHonored: true,
            currentOperatorPolicyRechecked: true,
            deliveryBehindInvalidOwners: true,
            failedIndividualMessagesDeferred: 20,
            mailboxMessages: 9,
            firstAttemptPriorityAcrossRetryCycles: true,
            earlierPermanentTransportFailures: 300,
            actualPerTickLimit: 60,
            healthyDeliveriesAmidFullRetryBacklog: 2,
            recoveredRecipientAdvancesByDueTime: true,
            recipientOnlyNoAttachments: true,
            preAcceptanceTransportRecovered: true,
            automaticPauseWithoutExtraWarning: true,
            retainedSeparateInactivityResetJob: true,
          },
          null,
          2,
        ) + '\n',
      );
    } finally {
      noFixtureDetails.mockRestore();
      transport?.close();
      await boss?.stop({ graceful: false });
      await runtime?.end();
      if (roleCreated) await owner.query(`drop owned by ${quotedRole}; drop role ${quotedRole}`);
      await owner.end();
    }
  }, 120_000);
});
