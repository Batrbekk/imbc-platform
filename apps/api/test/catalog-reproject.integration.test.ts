import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { catalogReprojectReport, reprojectVisibleCatalog } from '../src/database/catalog-reproject.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

// ADM-08, OPR-09 (06.12.2026): the catalogue card keeps the reference names of its projection time. After the
// temporary KPVED/TN VED names were replaced by the official ones, the one-off command re-projects every visible
// profile through the publication writer: the card gets the current names, nothing else moves (no visibility change,
// no news, no audit), one profile per transaction, and a second run writes nothing. Synthetic data only.
const OLD = 'Fixture 0012345678 ru';
const NEW = 'Официальное наименование ТН ВЭД (синт.)';

it.skipIf(!process.env.TEST_DATABASE_URL)('ADM-08: the one-off command re-projects visible catalogue cards with the current reference names', async () => {
  const owner = openTestPool();
  const role = 'catalog_reproject_' + randomUUID().replaceAll('-', '');
  let app: pg.Pool | undefined;
  let blocker: pg.PoolClient | undefined;
  let roleCreated = false;
  try {
    await resetDatabase(owner);
    await migrateThrough(owner);
    const workflow = await createVerifiedFixtureWorkflow(owner);
    const visible = [], drafts = [];
    try {
      for (let i = 0; i < 2; i++) {
        const g = await seedSubmissionProfile(owner);
        await workflow.verify(g);
        await workflow.green(g);
        visible.push(g);
      }
      drafts.push(await seedSubmissionProfile(owner));
    } finally {
      await workflow.close();
    }
    // The run as in the api container: the application role, not the owner.
    await owner.query(`create role ${pg.escapeIdentifier(role)} nologin`);
    roleCreated = true;
    await applyAppRoleGrants(owner, role);
    app = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c role=${role}`, max: 2 });

    type Row = { profile_id: string; card: string; header: string; refreshed_at: string };
    const rows = async () => (await owner.query<Row>(`select profile_id,card::text card,
        (to_jsonb(c)-'card'-'refreshed_at')::text header,refreshed_at::text refreshed_at from catalog_visible c order by profile_id`)).rows;
    const counts = async () => (await owner.query<{ news: string; audit: string }>(
      'select (select count(*) from portal_news_item) news,(select count(*) from audit_entries) audit')).rows[0]!;
    const published = await rows();
    expect(published.map((r) => r.profile_id).sort()).toEqual(visible.map((g) => g.profile).sort());
    expect(published.every((r) => r.card.includes(OLD))).toBe(true);
    const before = await counts();

    // The reference gets the official name; the published cards still carry the old one.
    await owner.query(`update dictionary_entry_translation t set name=$1 from dictionary_entry e join dictionary d on d.id=e.dictionary_id
      where t.dictionary_entry_id=e.id and d.code='tn_ved' and e.code='0012345678' and t.language='ru'`, [NEW]);
    expect((await rows()).every((r) => r.card.includes(OLD))).toBe(true);

    // A profile locked by another writer is refused within the bounded wait and left as it was; the others proceed.
    const [locked, other] = [...visible].sort((a, b) => a.profile.localeCompare(b.profile));
    blocker = await owner.connect();
    await blocker.query('begin');
    await blocker.query('select 1 from manufacturer_profile where id=$1 for update', [locked!.profile]);
    const refused = await reprojectVisibleCatalog(app);
    expect(refused).toEqual({ checked: 2, updated: 1, unchanged: 0, notCurrent: 0, gone: 0, failed: 1, failures: { '55P03': 1 } });
    expect(catalogReprojectReport(refused)).toBe('Каталог: проверено 2, обновлено 1, без изменений 0, '
      + 'не соответствуют публикации (оставлены как были) 0, уже скрыты 0, отказов 1 (55P03: 1)');
    await blocker.query('rollback');
    blocker.release();
    blocker = undefined;
    const partial = Object.fromEntries((await rows()).map((r) => [r.profile_id, r.card]));
    expect(partial[locked!.profile]).toContain(OLD);
    expect(partial[other!.profile]).toContain(NEW);

    // The repeated run completes the rest; only the card changes, the header and the visible set stay.
    const done = await reprojectVisibleCatalog(app);
    expect(done).toEqual({ checked: 2, updated: 1, unchanged: 1, notCurrent: 0, gone: 0, failed: 0, failures: {} });
    const after = await rows();
    expect(after.map((r) => r.profile_id)).toEqual(published.map((r) => r.profile_id));
    expect(after.map((r) => r.header)).toEqual(published.map((r) => r.header));
    for (const r of after) {
      expect(r.card).toContain(NEW);
      expect(r.card).not.toContain(OLD);
    }
    expect(after.map((r) => JSON.parse(r.card).verifiedRevisionIds)).toEqual(published.map((r) => JSON.parse(r.card).verifiedRevisionIds));
    expect(await owner.query('select 1 from catalog_visible where profile_id=$1', [drafts[0]!.profile])).toMatchObject({ rowCount: 0 });
    // No news item, notice or audit entry: the command only re-projects.
    expect(await counts()).toEqual(before);

    // Idempotent: a third run rolls every profile back and writes nothing, not even refreshed_at.
    expect(await reprojectVisibleCatalog(app)).toEqual({ checked: 2, updated: 0, unchanged: 2, notCurrent: 0, gone: 0, failed: 0, failures: {} });
    expect(await rows()).toEqual(after);
  } finally {
    if (blocker) {
      await blocker.query('rollback').catch(() => undefined);
      blocker.release();
    }
    await app?.end();
    if (roleCreated) await owner.query(`drop owned by ${pg.escapeIdentifier(role)}; drop role ${pg.escapeIdentifier(role)}`);
    await owner.end();
  }
}, 300_000);
