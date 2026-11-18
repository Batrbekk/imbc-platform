import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type pg from 'pg';
import { PG_POOL } from '../../database/database.module.js';

/** New API/worker code must not publish readiness against an older cooperation schema. */
@Injectable()
export class CooperationSchemaService implements OnModuleInit {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async onModuleInit(): Promise<void> {
    const refuse = () => new Error('Operator cooperation migration0037 must be ready before application startup');
    const relations = [
      'canonical_major_operator',
      'major_operator_set_guard',
      'works_with_mark',
      'works_with_mark_change',
    ];
    const functions = [
      'works_with_row_hash(jsonb)',
      'works_with_native_row(jsonb)',
      'works_with_view(jsonb,boolean)',
      'works_with_major_count(uuid)',
      'works_with_assert_actor(uuid,uuid,uuid,uuid,text)',
      'lock_major_operator_set()',
    ];
    const shape = await this.pool.query<{ ready: boolean }>(
      `select not exists(select 1 from unnest($1::text[]) t where to_regclass('public.'||t) is null)
        and not exists(select 1 from unnest($2::text[]) f where to_regprocedure('public.'||f) is null) as ready`,
      [relations, functions],
    );
    if (shape.rows[0]?.ready !== true) throw refuse();
    const binding = await this.pool.query<{ ready: boolean }>(
      `select (select count(*)=3 and count(distinct c.organization_id)=3
          and bool_and(c.code=any(array['NCOC','TCO','KPO']) and o.type='operator'
            and c.bootstrap_sql_sha256=$1 and c.source_revision=$2)
          from canonical_major_operator c join organizations o on o.id=c.organization_id)
        and not exists(select 1 from unnest($3::text[],$4::text[]) expected(relation,name)
          where not exists(select 1 from pg_trigger t where t.tgrelid=to_regclass('public.'||expected.relation)
            and t.tgname=expected.name and t.tgenabled='O')) as ready`,
      [
        'd4a3ab8c6cf124ffff0034e4254bd2ad25913851bd007ad3481d4c6f0dc933c3',
        '073fe16c097293c17474002438a35b0e6116c1f1',
        [
          'canonical_major_operator',
          'major_operator_set_guard',
          'organizations',
          'organizations',
          'works_with_mark',
          'works_with_mark_change',
          'works_with_mark_change',
          'works_with_mark_change',
          'works_with_mark',
          'major_operator_set_guard',
        ],
        [
          'canonical_major_operator_immutable',
          'major_operator_guard_private',
          'major_operator_serialize',
          'major_operator_limit',
          'works_with_row_guard',
          'works_with_change_seal',
          'works_with_change_complete',
          'works_with_change_append_only',
          'works_with_no_truncate',
          'major_operator_guard_no_truncate',
        ],
      ],
    );
    if (binding.rows[0]?.ready !== true) throw refuse();
    // Runtime has EXECUTE on this narrow native function, never SELECT on the private guard.
    // Its read/lock path verifies the singleton without changing its revision or writing business rows.
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout = '10s'; SET LOCAL statement_timeout = '15s'");
      await client.query('SELECT public.lock_major_operator_set()');
      await client.query('COMMIT');
    } catch {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* The startup verification never publishes readiness. */
      }
      throw refuse();
    } finally {
      client.release(true);
    }
  }
}
