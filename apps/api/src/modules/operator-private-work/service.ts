import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import {
  staffWorkQuerySchema,
  staffWorkSummarySchema,
  workCreateSchema,
  workUpdateSchema,
  workVersionSchema,
  workRowSchema,
  workDeletedSchema,
} from '@imbc/contracts';
import { ENV, type Env } from '../../config/env.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { AuditService } from '../../common/audit.service.js';
import { ActorDenied, actorTransaction, isUuid, notFound } from '../../common/actor-transaction.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { policyForTransaction } from '../../common/policy.js';
import { transactionWasRolledBack } from '../../database/transaction.js';
import type { AuthUser } from '../auth/auth.types.js';
import { OperatorCooperationService } from '../operator-cooperation/operator-cooperation.service.js';
import { runCooperationAction, type CooperationScope } from '../operator-cooperation/cooperation-scope.js';
import { acceptInquiryFile } from '../operator-requests/portal-inquiry-files.validation.js';
import { PRIVATE_FILE_READ_BUDGET, verifyStoredContent, StoredContentCorrupt } from '../files/file-content.js';
import { OBJECT_STORAGE, type ObjectStorage } from '../files/object-storage.js';
import { conflict, invalid, listWork, only, relation, writeEntry } from './store.js';
import { runOperatorNotes } from '../operator-notes/operator-notes-scope.js';
const path = '/api/v1/operator/companies/:profileId/work';
const unavailable = () => new ProblemException(503, 'storage_unavailable', 'Хранилище недоступно');
@Injectable()
export class PrivateWorkService {
  private readonly log = new Logger(PrivateWorkService.name);
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(ENV) private readonly env: Pick<Env, 'S3_BUCKET_FILES'>,
    // P1-05 (05.12.2026): a cooperation entry no longer raises an SME request; the dependency stays for the module wiring.
    _cooperation: OperatorCooperationService,
  ) {}
  private run<T>(
    a: AuthUser,
    p: string,
    ip: string | null,
    write: boolean,
    fn: (tx: Database, scope: CooperationScope) => Promise<T>,
  ) {
    return runCooperationAction(this.pool, this.audit, a, p, 'operator', path, ip, async (tx, _queue, scope) => {
      if (
        (await policyForTransaction(tx)).can(
          a.role,
          write ? 'operator_notes.write' : 'operator_notes.read',
          'd_operator',
        ) !== 'own'
      )
        throw new ActorDenied();
      return fn(tx, scope);
    });
  }
  list(a: AuthUser, p: string, ip: string | null) {
    return this.run(a, p, ip, false, (tx) => listWork(tx, a, p));
  }
  /**
   * P1-05, owner's decision 05.12.2026 (designer's wave 2; instead of OPR-22 «visible to the SME and the director» of
   * 30.11.2026): operator notes and visits — and their files — are visible to the operator's own organisation only. The
   * IMBC reading surface stays as a route so that a direct address is refused with a denial record: the policy no longer
   * grants `operator_notes.read` to IMBC roles, and this boundary refuses them even if a row came back (GEN-08).
   */
  private runStaff<T>(a: AuthUser, p: string, ip: string | null, _kind: 'note' | 'visit',
    _fn: (tx: Database) => Promise<T>, attachment = false) {
    const route = '/v1/profiles/:profileId/operator-activity' + (attachment ? '/:id/attachments/:fileId' : '');
    return runOperatorNotes(this.pool, this.audit, a, p, false, route, ip, async (): Promise<T> => {
      throw new ActorDenied();
    });
  }
  /**
   * Numbers for the director's «Взаимодействия» (roles-matrix 28.11: the director «читает сводные показатели» of
   * cooperation, visits and notes): visits and notes of operators on the profile — counts only, no text, author, date,
   * organisation or file. Since migration 0107 (owner's decision 30.11.2026) the earlier records live in the new section
   * (`operator_relation_entries`) with a «перенесено из» link; an earlier row is counted from its own table only when it
   * has no such entry, so each record is counted once. P1-05 (05.12.2026): the director no longer reads the records, so
   * the counts are given under `imbc_records.read` to the director only; like the lists, a read is not an audit event
   * (only a refusal is), so opening a profile does not write the journal.
   */
  summary(a: AuthUser, p: string, ip: string | null) {
    return actorTransaction(this.pool, this.audit, a,
      { action: 'imbc_records.read', dataClass: 'c_imbc', route: '/v1/profiles/:profileId/operator-activity/summary', ip }, async (tx) => {
      const actual = await only<{ role: string; type: string; org: string }>(tx, sql`select u.role,o.type,u.organization_id as org
        from user_accounts u join organizations o on o.id=u.organization_id where u.id=${a.id} and u.state='active' for share of o`);
      if (!actual || actual.role !== 'director' || a.role !== 'director' || actual.type !== 'imbc' || actual.org !== a.organizationId)
        throw new ActorDenied();
      if (!isUuid(p)) throw notFound();
      const scope = await only<{ profileId: string; manufacturerOrganizationId: string }>(tx, sql`select p.id as "profileId",
        p.organization_id as "manufacturerOrganizationId" from manufacturer_profile p join organizations o on o.id=p.organization_id
        and o.type='manufacturer' where p.id=${p}`);
      if (!scope) throw notFound();
      const row = await only<{ visits: number; notes: number }>(tx, sql`select
        (select count(*)::int from operator_visit_mark n
          where n.profile_id=${scope.profileId} and n.manufacturer_organization_id=${scope.manufacturerOrganizationId}
          and not exists(select 1 from operator_relation_entries m where m.migrated_from='operator_visit_mark' and m.migrated_from_id=n.id))
        + (select count(*)::int from operator_company_relations r join operator_relation_entries e on e.relation_id=r.id
          join organizations o on o.id=r.operator_organization_id and o.type='operator'
          where r.profile_id=${scope.profileId} and e.kind='visit' and e.deleted_at is null) visits,
        (select count(*)::int from operator_note n
          where n.profile_id=${scope.profileId} and n.manufacturer_organization_id=${scope.manufacturerOrganizationId} and n.deleted_at is null
          and not exists(select 1 from operator_relation_entries m where m.migrated_from='operator_note' and m.migrated_from_id=n.id))
        + (select count(*)::int from operator_company_relations r join operator_relation_entries e on e.relation_id=r.id
          join organizations o on o.id=r.operator_organization_id and o.type='operator'
          where r.profile_id=${scope.profileId} and e.kind='note' and e.deleted_at is null) notes`);
      return staffWorkSummarySchema.parse({ visits: row!.visits, notes: row!.notes });
    });
  }
  listStaff(a: AuthUser, p: string, raw: unknown, ip: string | null) {
    const {kind,offset} = parseOrThrow(staffWorkQuerySchema, raw);
    void offset;
    return this.runStaff(a, p, ip, kind, async () => undefined);
  }
  mutate(
    a: AuthUser,
    p: string,
    id: string | null,
    verb: 'create' | 'update' | 'delete',
    raw: unknown,
    key: unknown,
    ip: string | null,
  ) {
    return this.run(a, p, ip, true, async (tx) => {
      if (typeof key !== 'string' || !isUuid(key)) throw invalid();
      if (id && !isUuid(id)) throw notFound();
      const result = (
        verb === 'delete' ? workVersionSchema : verb === 'update' ? workUpdateSchema : workCreateSchema
      ).safeParse(raw);
      if (!result.success) throw invalid();
      const b = result.data,
        fingerprint = createHash('sha256')
          .update(JSON.stringify([a.organizationId, p, id, verb, b]))
          .digest('hex');
      const prev = await only<{ fingerprint: string; receipt: unknown }>(
        tx,
        sql`select fingerprint,receipt from operator_relation_operations where actor=${a.id} and operation_key=${key}`,
      );
      if (prev) {
        if (prev.fingerprint !== fingerprint) throw conflict();
        return (verb === 'delete' ? workDeletedSchema : workRowSchema).parse(prev.receipt);
      }
      // P1-05, owner's decision 05.12.2026 (designer's wave 2; instead of the SME pre-moderation of 29.11.2026, OPR-19/20):
      // the operator's own cooperation mark counts at once. The public «N из 3», the catalogue filter and the exports read
      // the latest own entry of each major operator (works_with_major_count, migration 0124), so no SME request is raised.
      const receipt = await writeEntry(
        tx,
        a,
        p,
        id,
        'expectedVersion' in b ? b.expectedVersion : null,
        'kind' in b ? b : null,
      );
      await this.audit.record(
        {
          userId: a.id,
          organizationId: a.organizationId,
          action: 'operator_work.' + verb,
          objectType: 'operator_relation_entry',
          objectId: receipt.id,
          ip,
        },
        tx,
      );
      await tx.execute(
        sql`insert into operator_relation_operations(actor,operation_key,fingerprint,receipt) values(${a.id},${key},${fingerprint},${JSON.stringify(receipt)}::jsonb)`,
      );
      return receipt;
    });
  }
  async upload(a: AuthUser, p: string, file: Express.Multer.File | undefined, ip: string | null) {
    await this.run(a, p, ip, true, async () => undefined);
    const f = await acceptInquiryFile(file),
      id = randomUUID(),
      bucket = this.env.S3_BUCKET_FILES,
      key = 'operator-work/' + id;
    const clean = async () => {
      try {
        await this.storage.remove(bucket, key);
      } catch {
        this.log.warn('Private work file cleanup deferred');
      }
    };
    try {
      await this.storage.put(bucket, key, f.bytes, f.mimeType);
    } catch {
      await clean();
      throw unavailable();
    }
    let started = false;
    try {
      return await this.run(a, p, ip, true, async (tx) => {
        started = true;
        const rel = await relation(tx, a, p, true);
        await tx.execute(
          sql`insert into operator_relation_files(id,relation_id,operator_organization_id,uploader,name,media_type,size_bytes,digest) values(${id},${rel},${a.organizationId},${a.id},${f.name},${f.mimeType},${f.bytes.length},${f.sha256})`,
        );
        await this.audit.record(
          {
            userId: a.id,
            organizationId: a.organizationId,
            action: 'operator_work.file_uploaded',
            objectType: 'operator_relation_file',
            objectId: id,
            ip,
          },
          tx,
        );
        return { id, name: f.name, mimeType: f.mimeType, sizeBytes: f.bytes.length };
      });
    } catch (err) {
      if (!started || transactionWasRolledBack(err)) await clean();
      throw err;
    }
  }
  async download(
    a: AuthUser,
    p: string,
    id: string,
    file: string,
    ip: string | null,
    head: boolean,
    signal?: AbortSignal,
    audience: 'operator' | 'staff' = 'operator',
  ) {
    if (!isUuid(id) || !isUuid(file)) throw notFound();
    const run = <T>(fn: (tx: Database) => Promise<T>) =>
      audience === 'staff' ? this.runStaff(a, p, ip, 'visit', fn, true) : this.run(a, p, ip, false, fn);
    const access = audience === 'staff' ? sql`e.kind='visit'` : sql`r.operator_organization_id=${a.organizationId}`;
    const load = async (tx: Database) => {
      const r = await only<{ id: string; name: string; mime: string; size: number; digest: string; key: string }>(
        tx,
        sql`select f.id,f.name,f.media_type as mime,f.size_bytes as size,f.digest,coalesce(f.storage_key,'operator-work/'||f.id) as key from operator_relation_files f join operator_relation_entries e on e.id=f.entry_id and e.deleted_at is null join operator_company_relations r on r.id=e.relation_id where r.profile_id=${p} and ${access} and e.id=${id} and f.id=${file} and f.removed_at is null`,
      );
      if (!r) throw notFound();
      return r;
    };
    const before = await run(load),
      release = PRIVATE_FILE_READ_BUDGET.acquire(a.id, before.size);
    try {
      let bytes: Buffer | null;
      try {
        bytes = await verifyStoredContent(
          this.storage,
          this.env.S3_BUCKET_FILES,
          // A visit moved from the earlier page keeps its original private object (migration 0107).
          before.key,
          { byteSize: before.size, checksum: before.digest },
          !head,
          { signal },
        );
      } catch (e) {
        if (e instanceof StoredContentCorrupt)
          throw new ProblemException(409, 'file_content_corrupt', 'Файл повреждён');
        throw unavailable();
      }
      await run(async (tx) => {
        const now = await load(tx);
        if (now.digest !== before.digest || now.size !== before.size || now.key !== before.key || signal?.aborted)
          throw unavailable();
        if (!head)
          await this.audit.record(
            {
              userId: a.id,
              organizationId: a.organizationId,
              action: 'file.downloaded',
              objectType: 'operator_relation_file',
              objectId: now.id,
              ip,
            },
            tx,
          );
      });
      const stream = Readable.from(bytes === null ? [] : [bytes]);
      if (head) release();
      else {
        const timer = setTimeout(() => stream.destroy(), 120000);
        timer.unref();
        const done = () => {
          clearTimeout(timer);
          release();
        };
        stream.once('end', done);
        stream.once('close', done);
        stream.once('error', done);
      }
      return { ...before, stream };
    } catch (e) {
      release();
      throw e;
    }
  }
}
