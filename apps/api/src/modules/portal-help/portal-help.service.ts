import { Inject, Injectable } from '@nestjs/common';
import { catalogDownloadContext, helpFeed, helpEditorList, helpSave, type HelpFields } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { z } from 'zod';
import { ActorDenied, actorTransaction, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';

const ctxErr = () => new ProblemException(409, 'help_context_changed', 'Изменилась сессия');
const conflict = () =>
  new ProblemException(409, 'help_version_conflict', 'Статья или настройки изменились; обновите данные');
const meta = z.strictObject({ expectedVersion: z.int().positive() });
const support = z.strictObject({ expectedVersion: z.int().nonnegative(), email: z.email().max(254).nullable() });
const org = {
  operator: 'operator',
  observer: 'observer',
  manufacturer: 'manufacturer',
  administrator: 'imbc',
  expert: 'imbc',
  director: 'imbc',
} as const;
const idSchema = z.uuid();
@Injectable()
export class PortalHelpService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}
  private run<T>(
    user: AuthUser,
    edit: boolean,
    context: string | undefined,
    ip: string | null,
    route: string,
    task: (tx: Database) => Promise<T>,
  ) {
    if ((edit || context !== undefined) && context !== catalogDownloadContext(user)) throw ctxErr();
    return actorTransaction(
      this.pool,
      this.audit,
      user,
      { action: edit ? 'help.manage' : 'help.read', dataClass: edit ? 'e_administration' : 'a_register', ip, route },
      async (tx) => {
        const u = (
          await tx.execute<{ role: string; oid: string; type: string }>(
            sql`select u.role,u.organization_id oid,o.type from user_accounts u join organizations o on o.id=u.organization_id where u.id=${user.id} and u.state='active' for share of o`,
          )
        ).rows[0];
        if (
          !u ||
          u.oid !== user.organizationId ||
          u.role !== user.role ||
          u.type !== user.organizationType ||
          org[user.role] !== u.type ||
          (edit && user.role !== 'administrator')
        )
          throw new ActorDenied();
        return task(tx);
      },
    );
  }
  private async contact(tx: Database) {
    const r = (
      await tx.execute<{ email: string | null; version: number }>(
        sql`select support_email email,version from portal_help_contact where id=1`,
      )
    ).rows[0];
    return r ?? { email: null, version: 0 };
  }
  feed(user: AuthUser, lang: unknown, ctx: string | undefined, ip: string | null) {
    return this.run(user, false, ctx, ip, '/v1/help', async (tx) => {
      const l = parseOrThrow(z.enum(['ru', 'kk', 'en']), lang ?? user.locale);
      // No role parameter or editor fields enter the reader projection.
      const items = (
        await tx.execute(
          sql`select a.id,a.category,a.title_i18n->>${l} title,a.content_i18n->>${l} content from help_article_roles r join help_articles a on a.id=r.article_id where r.role=${user.role} and a.state='published' and a.deleted_at is null order by a.sort_order,a.updated_at desc,a.id`,
        )
      ).rows;
      return helpFeed.parse({ items, supportEmail: (await this.contact(tx)).email });
    });
  }
  list(user: AuthUser, ctx: string | undefined, ip: string | null) {
    return this.run(user, true, ctx, ip, '/v1/admin/help', async (tx) => {
      const items = (
        await tx.execute(
          sql`select a.id,a.version,a.state,a.category,a.title_i18n title,a.content_i18n content,to_char(a.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "updatedAt",array(select r.role::text from help_article_roles r where r.article_id=a.id order by r.role) roles from help_articles a where a.deleted_at is null order by a.updated_at desc,a.id`,
        )
      ).rows;
      const c = await this.contact(tx);
      return helpEditorList.parse({ items, supportEmail: c.email, contactVersion: c.version });
    });
  }
  save(user: AuthUser, id: string, raw: unknown, ctx: string | undefined, ip: string | null) {
    return this.run(user, true, ctx, ip, '/v1/admin/help/articles/:id', async (tx) => {
      if (!idSchema.safeParse(id).success) throw notFound();
      const { expectedVersion, article } = parseOrThrow(helpSave, raw),
        a: HelpFields = article;
      const title = JSON.stringify(a.title),
        content = JSON.stringify(a.content);
      const rows =
        expectedVersion === 0
          ? await tx.execute(
              sql`insert into help_articles(id,category,title_i18n,content_i18n,state,updated_by_user_id) values(${id},${a.category},${title}::jsonb,${content}::jsonb,${a.state},${user.id}) on conflict(id) do nothing returning version`,
            )
          : await tx.execute(
              sql`update help_articles set category=${a.category}, title_i18n=${title}::jsonb,content_i18n=${content}::jsonb,state=${a.state},version=version+1,updated_at=clock_timestamp(),updated_by_user_id=${user.id} where id=${id} and version=${expectedVersion} and deleted_at is null returning version`,
            );
      if (!rows.rowCount) throw conflict();
      await tx.execute(sql`delete from help_article_roles where article_id=${id}`);
      for (const role of a.roles)
        await tx.execute(sql`insert into help_article_roles(article_id,role) values(${id},${role})`);
      const version = Number(rows.rows[0]!.version);
      await this.audit.record(
        {
          userId: user.id,
          organizationId: user.organizationId,
          action: expectedVersion ? 'help.updated' : 'help.created',
          objectType: 'help_article',
          objectId: id,
          ip,
          diff: { version, state: a.state, roles: a.roles },
        },
        tx,
      );
      return { id, version };
    });
  }
  remove(user: AuthUser, id: string, raw: unknown, ctx: string | undefined, ip: string | null) {
    return this.run(user, true, ctx, ip, '/v1/admin/help/articles/:id', async (tx) => {
      if (!idSchema.safeParse(id).success) throw notFound();
      const { expectedVersion } = parseOrThrow(meta, raw);
      const r = await tx.execute(
        sql`update help_articles set deleted_at=clock_timestamp(),updated_at=clock_timestamp(),updated_by_user_id=${user.id},version=version+1 where id=${id} and deleted_at is null and version=${expectedVersion} returning version`,
      );
      if (!r.rowCount) throw conflict();
      await this.audit.record(
        {
          userId: user.id,
          organizationId: user.organizationId,
          action: 'help.deleted',
          objectType: 'help_article',
          objectId: id,
          ip,
          diff: { version: expectedVersion + 1 },
        },
        tx,
      );
      return { id, version: expectedVersion + 1 };
    });
  }
  setContact(user: AuthUser, raw: unknown, ctx: string | undefined, ip: string | null) {
    return this.run(user, true, ctx, ip, '/v1/admin/help/support', async (tx) => {
      const { expectedVersion: v, email } = parseOrThrow(support, raw);
      const r =
        v === 0
          ? await tx.execute(
              sql`insert into portal_help_contact(id,support_email,version,updated_by_user_id) values(1,${email},1,${user.id}) on conflict do nothing returning version`,
            )
          : await tx.execute(
              sql`update portal_help_contact set support_email=${email},updated_by_user_id=${user.id},version=version+1 where id=1 and version=${v} returning version`,
            );
      if (!r.rowCount) throw conflict();
      await this.audit.record(
        {
          userId: user.id,
          organizationId: user.organizationId,
          action: 'help.contact_updated',
          objectType: 'help_contact',
          objectId: '1',
          ip,
          diff: { version: v + 1 },
        },
        tx,
      );
      return { version: v + 1 };
    });
  }
}
