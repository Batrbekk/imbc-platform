import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { ENV, type Env } from '../config/env.js';
import { DB, type Database } from '../database/database.module.js';
import { databaseErrorSummary } from '../database/pg-errors.js';
import { policyForTransaction } from '../common/policy.js';
import { type Role } from '@imbc/contracts';
import { digestMail } from '../mail/design.js';
import { MailService } from '../mail/mail.service.js';
import { toLocale } from '../mail/templates.js';
import { current, publicItem, join } from '../modules/portal-news/portal-news.service.js';
import { appLink } from '../notifications/links.js';

const boundary = sql`(date_trunc(case when d.frequency='weekly' then 'week' else 'month' end, now() at time zone 'Asia/Almaty'))::date`;
const due = sql`d.enabled and d.email_since is not null and d.frequency in ('weekly','monthly')
  and (d.email_since at time zone 'Asia/Almaty')::date < ${boundary} and (d.email_through is null or d.email_through < ${boundary}-1)`;
const active = sql`u.state='active' and u.id=d.user_id and u.role=d.role and u.organization_id=d.org_id
  and u.role='operator' and o.type='operator'`;
type Key = { id: string; org: string; role: Role };
@Injectable()
export class NewsDigestJob {
  private readonly logger = new Logger(NewsDigestJob.name);
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env: Env,
    private readonly mail: MailService,
  ) {}
  async run() {
    // Page by current account id so a single bad mailbox cannot starve subsequent recipients.
    let after: string | null = null,
      failed = 0;
    for (;;) {
      const batch: Key[] = (
        await this.db.execute<Key>(sql`select u.id,d.org_id org,d.role from portal_news_digest d
        join user_accounts u on u.id=d.user_id join organizations o on o.id=u.organization_id where ${active} and ${due}
        and (${after}::uuid is null or u.id>${after}::uuid) order by u.id limit 40`)
      ).rows;
      for (const key of batch) {
        try {
          await this.deliver(key);
        } catch (error) {
          failed++;
          this.logger.warn(databaseErrorSummary(error) ?? { error: 'delivery_failed' }, 'Digest delivery deferred');
        }
      }
      if (batch.length < 40) break;
      after = batch[batch.length - 1]!.id;
    }
    if (failed) throw new Error('News digest deliveries deferred: ' + failed);
  }
  private deliver(key: Key) {
    return this.db.transaction(async (tx) => {
      const row = (
        await tx.execute<{ email: string; locale: string; since: string; start_date: string; end_date: string }>(sql`
        select u.email,u.locale,d.email_since::text since,
        (${boundary}-case when d.frequency='weekly' then interval '7 days' else interval '1 month' end)::date::text start_date,
        (${boundary}-1)::text end_date from portal_news_digest d join user_accounts u on u.id=d.user_id
        join organizations o on o.id=u.organization_id join notification_rule r on r.code='NEWS-DIGEST' and r.enabled
        where d.user_id=${key.id} and d.org_id=${key.org} and d.role=${key.role} and ${active} and ${due}
        for update of d for share of u,o`)
      ).rows[0];
      if (!row || (await policyForTransaction(tx)).can(key.role, 'news.read', 'a_register') === null) return;
      const language = toLocale(row.locale);
      const items = (
        await tx.execute<{ item: { title: string; body: string } }>(sql`select ${publicItem(language)} item ${join}
        where ${current} and n.published_at>=${row.since}::timestamptz and (n.published_at at time zone 'Asia/Almaty')::date between ${row.start_date}::date and ${row.end_date}::date
        order by n.published_at desc,n.id desc limit 10`)
      ).rows.map((r) => r.item);
      if (items.length) {
        const period = row.start_date + ' — ' + row.end_date;
        await this.mail.sendOnceInTransaction(
          tx,
          {
            ruleCode: 'NEWS-DIGEST',
            eventKey: [key.id, key.org, key.role, row.start_date, row.end_date].join(':'),
            to: row.email,
            accountId: key.id,
            language,
          },
          digestMail(language, period, items, appLink(this.env.PUBLIC_URL, '/news')),
        );
      }
      await tx.execute(
        sql`update portal_news_digest set email_through=${row.end_date}::date where user_id=${key.id} and org_id=${key.org} and role=${key.role}`,
      );
    });
  }
}
