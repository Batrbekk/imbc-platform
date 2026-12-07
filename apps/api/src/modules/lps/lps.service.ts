import type { QueueDb } from '../../database/transaction.js';
import { readLpsAttachment, type RegisterLpsAttachment } from './lps-project-attachment.js';
import {
  COMMODITY_GROUPS,
  DICTIONARY_CODE_PATTERNS,
  LPS_STAFF_ROLES,
  lpsCompanyListSchema,
  lpsCompanyQuerySchema,
  lpsCompanyWriteSchema,
  lpsDashboardSchema,
  lpsEntrySubmissionSchema,
  type LpsEntrySubmission,
  lpsEvidenceQuerySchema,
  lpsFiltersSchema,
  lpsListSchema,
  lpsManufacturerLookupQuerySchema,
  lpsManufacturerLookupResponseSchema,
  type LpsManufacturerLookupItem,
  lpsQuerySchema,
  lpsSourceResolutionWriteSchema,
  lpsUuidSchema,
  type LpsCompanyWrite,
  type LpsEntryWrite,
} from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { actorTransaction, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { policyForTransaction, type PolicyEngine } from '../../common/policy.js';
import { ProblemException } from '../../common/problem.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { auditEntries } from '../../database/schema/index.js';
import type { AuthUser } from '../auth/auth.types.js';
import { catalogInternalCte } from '../catalog/catalog-internal-query.js';
import { catalogCompanyNames } from '../catalog/catalog-company-name.js';
import { canReadInternalProfileLink, projectLpsStaffEntry } from './lps-profile-visibility.js';
import { LPS_AUDIT_ROUTES, type LpsAuditAction, type LpsAuditRoute } from './lps-audit-routes.js';
import { appendLpsResolution, listLpsEvidence, listLpsResolutions } from './lps-evidence.js';
import { escapeLpsLike, lpsDashboardCounts, lpsPageIds } from './lps-query.js';
import { compareLpsReferences, readLpsCompanies, readLpsEntries, readLpsReferences } from './lps-read.js';

const invalidReference = () => new ProblemException(400, 'lps_reference', 'Недопустимое значение справочника');
const childScope = () => new ProblemException(400, 'lps_child_scope', 'Дочерняя запись не принадлежит этой записи LPS');
const companyInUse = () =>
  new ProblemException(409, 'lps_company_in_use', 'Компания используется в активных записях LPS');
class LpsScopeDenied extends ProblemException {
  constructor(code = 'forbidden', title = 'Нет прав на полный реестр LPS') {
    super(403, code, title);
  }
}
const profileLinkRequiresCatalog = {
  en: 'Only an SME or the general director can change the project company or its manufacturer profile link.',
  ru: 'Изменить компанию проекта или его связь с профилем производителя могут только специалист и генеральный директор.',
  kk: 'Жобаның компаниясын немесе оның өндіруші профилімен байланысын тек маман мен бас директор өзгерте алады.',
} as const;
const decisionSessionChanged = {
  kk: 'Ағымдағы сеанс шешім дайындалған аккаунтқа сәйкес келмейді.',
  ru: 'Текущий сеанс не соответствует аккаунту, в котором подготовили решение.',
  en: 'The current session does not match the account that prepared this decision.',
} as const;
const logger = new Logger('Lps');
type Context = { actor: AuthUser; ip: string | null };
@Injectable()
export class LpsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}
  private async run<T>(
    context: Context,
    action: LpsAuditAction,
    route: LpsAuditRoute,
    run: (tx: Database, policy: PolicyEngine, queue:QueueDb) => Promise<T>,
  ) {
    try {
      // ADM-02: reads share the actor row with the parallel project reads of the same page; writes keep the exclusive lock.
      return await actorTransaction(this.pool, this.audit, context.actor, { action, route, ip: context.ip, read: action !== 'lps.edit' }, async (tx,queue) => {
      // Actor is already locked by actorTransaction. Lock its organisation before dictionary/LPS rows.
      const actual = (await tx.execute<{ role: AuthUser['role']; organizationId: string; type: string }>(sql`
        select a.role,a.organization_id as "organizationId",o.type from user_accounts a
        join organizations o on o.id=a.organization_id where a.id=${context.actor.id} and a.state='active'
        for share of o`)).rows[0];
      if (!actual || actual.role !== context.actor.role || actual.organizationId !== context.actor.organizationId
        || actual.type !== 'imbc' || context.actor.organizationType !== actual.type
        || !LPS_STAFF_ROLES.some(role => role === actual.role)) throw new LpsScopeDenied();
      const policy = await policyForTransaction(tx);
      if (policy.can(actual.role, action, 'g_lps') !== 'all') throw new LpsScopeDenied();
      // Until IMBC agrees the compact field selection, operator full reads fail closed.
      // The dictionary guard is always first: this also prevents metadata changes between page IDs and graph reads.
      await tx.execute(sql`select pg_advisory_xact_lock_shared(2146711107,3)`);
      await tx.execute(
        action === 'lps.edit'
          ? sql`select pg_advisory_xact_lock(2146711110,0)`
          : sql`select pg_advisory_xact_lock_shared(2146711110,0)`,
      );
      return run(tx, policy, queue);
      });
    } catch (error) {
      if (error instanceof LpsScopeDenied) {
        try { await this.audit.record({ userId: context.actor.id, organizationId: context.actor.organizationId,
          action, objectType: 'route', objectId: route, outcome: 'denied', ip: context.ip }); }
        catch { logger.warn('LPS denial audit unavailable'); }
      }
      throw error;
    }
  }
  private requireProfileSelection(policy: PolicyEngine, actor: AuthUser) {
    if (policy.can(actor.role, 'lps.edit', 'g_lps') !== 'all' || !canReadInternalProfileLink(policy, actor.role)) {
      const locale = actor.locale === 'en' || actor.locale === 'kk' ? actor.locale : 'ru';
      throw new LpsScopeDenied('lps_profile_link_requires_catalog', profileLinkRequiresCatalog[locale]);
    }
  }
  manufacturerProfiles(context: Context, raw: unknown) {
    return this.run(context, 'lps.read', LPS_AUDIT_ROUTES.manufacturerProfiles, async (tx, policy) => {
      this.requireProfileSelection(policy, context.actor);
      const { q, profileId, locale } = lpsManufacturerLookupQuerySchema.parse(raw);
      const like = q === undefined ? null : `%${escapeLpsLike(q)}%`;
      // Use the internal catalogue's current names, including the editable producer drafts visible to these staff.
      // Delta v1.4: the short name and the short legal form, as in the catalogue («КазСтрой · ТОО»).
      const matches = profileId ? sql`profile_id=${profileId}::uuid`
        : sql`(name_ru ilike ${like} or name_en ilike ${like} or bin ilike ${like})`;
      const { rows } = await tx.execute<{ id: string; bin: string | null; organizationName: string; legalName: string | null;
        alternativeName: string | null; legalFormSource: string | null }>(sql`
        ${catalogInternalCte()} select v.profile_id as id,bin,organization_name as "organizationName",legal_name as "legalName",
          alternative_name as "alternativeName",legal_form_source as "legalFormSource" from catalog_visible v
        where ${matches} and exists (select 1 from organizations o where o.id=v.organization_id and o.type='manufacturer')
        order by name_sort, v.profile_id limit 20`);
      const items: LpsManufacturerLookupItem[] = rows.map((row) => {
        const names = catalogCompanyNames(row.bin ?? '', row.organizationName, row.legalName, row.alternativeName, row.legalFormSource);
        return { id: row.id, name: locale === 'en' ? names.nameEn : names.nameRu, bin: row.bin, legalForm: names.legalForm };
      });
      return lpsManufacturerLookupResponseSchema.parse({ items });
    });
  }
  private async record(
    tx: Database,
    context: Context,
    objectType: 'lps_company' | 'lps_entry',
    id: string,
    before: unknown,
    after: unknown,
    operation: 'create' | 'update' | 'delete',
  ) {
    await this.audit.record(
      {
        userId: context.actor.id,
        organizationId: context.actor.organizationId,
        action: 'lps.edit',
        objectType,
        objectId: id,
        ip: context.ip,
        diff: { operation, before, after },
      },
      tx,
    );
  }
  private async company(tx: Database, id: string, locale = 'kk') {
    const result = (await readLpsCompanies(tx, [id], locale)).get(id);
    if (!result) throw notFound();
    return result;
  }
  private async entry(tx: Database, id: string, locale = 'kk') {
    const result = (await readLpsEntries(tx, [id], locale)).get(id);
    if (!result) throw notFound();
    return result;
  }
  /** Selected and prior reference IDs are batched. Retired values are retainable only in the same field. */
  private async choices(tx: Database, requested: { id: string; dictionary: string; prior: boolean }[]) {
    if (!requested.length) return;
    const all = [...new Set(requested.map((value) => value.id))].sort();
    const rows: {
      id: string;
      code: string;
      dictionary: string;
      retired: Date | null;
      parent: string | null;
      parentDictionary: string | null;
      parentCode: string | null;
    }[] = [];
    for (let index = 0; index < all.length; index += 1000) {
      const result = await tx.execute<(typeof rows)[number]>(sql`
        select de.id,de.code,d.code dictionary,de.retired_at retired,de.parent_entry_id parent,pd.code "parentDictionary",p.code "parentCode"
        from dictionary_entry de join dictionary d on d.id=de.dictionary_id
        left join dictionary_entry p on p.id=de.parent_entry_id left join dictionary pd on pd.id=p.dictionary_id
        where de.id=any(${sql.param(all.slice(index, index + 1000))}::uuid[]) order by de.id for share of de
      `);
      rows.push(...result.rows);
    }
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const input of requested) {
      const row = byId.get(input.id);
      if (!row || row.dictionary !== input.dictionary || (row.retired !== null && !input.prior))
        throw invalidReference();
      if (
        (row.dictionary === 'programme' || row.dictionary === 'country') &&
        !DICTIONARY_CODE_PATTERNS[row.dictionary].test(row.code)
      ) throw invalidReference();
      if (
        row.dictionary === 'commodity_type' &&
        (row.parentDictionary !== 'commodity_group' || !COMMODITY_GROUPS.some(code => code === row.parentCode))
      )
        throw invalidReference();
    }
  }
  list(context: Context, rawQuery: unknown) {
    const query = lpsQuerySchema.parse(rawQuery);
    return this.run(context, 'lps.read', LPS_AUDIT_ROUTES.entries, async (tx, policy) => {
      const canReadLink = canReadInternalProfileLink(policy, context.actor.role);
      const page = await lpsPageIds(tx, query);
      const graph = await readLpsEntries(tx, page.ids, query.locale);
      return lpsListSchema.parse({
        total: page.total,
        offset: query.offset,
        limit: query.limit,
        items: page.ids.map((id, index) => ({ ...projectLpsStaffEntry(graph.get(id)!, canReadLink), rowNumber: query.offset + index + 1 })),
      });
    });
  }
  readEntry(context: Context, rawId: unknown, locale = 'kk', includeAttachment = false) {
    const id = lpsUuidSchema.parse(rawId);
    return this.run(context, 'lps.read', LPS_AUDIT_ROUTES.entry, async (tx, policy) => {
      const row = projectLpsStaffEntry(await this.entry(tx,id,locale),canReadInternalProfileLink(policy,context.actor.role));
      // Older clients use a strict entry schema. Do not query or expose the private pin without explicit opt-in.
      if (!includeAttachment) return row;
      // Historical installations and immutable import replays can predate the private attachment relation.
      const installed=(await tx.execute<{ok:boolean}>(sql`select to_regclass('public.lps_project_attachment') is not null ok`)).rows[0]?.ok;
      return installed ? {...row,attachment:await readLpsAttachment(tx,id,context.actor.organizationId)} : row;
    });
  }
  sourceEvidence(context: Context, rawId: unknown, rawQuery: unknown) {
    const id = lpsUuidSchema.parse(rawId);
    const query = lpsEvidenceQuerySchema.parse(rawQuery);
    return this.run(context, 'lps.read', LPS_AUDIT_ROUTES.sourceEvidence, (tx) =>
      listLpsEvidence(tx, this.audit, context, id, query),
    );
  }
  sourceResolutions(context: Context, rawId: unknown, rawRowId: unknown, rawQuery: unknown) {
    const id = lpsUuidSchema.parse(rawId);
    const rowId = lpsUuidSchema.parse(rawRowId);
    const query = lpsEvidenceQuerySchema.parse(rawQuery);
    return this.run(context, 'lps.read', LPS_AUDIT_ROUTES.sourceResolutions, (tx) =>
      listLpsResolutions(tx, this.audit, context, id, rowId, query),
    );
  }
  addSourceResolution(context: Context, rawId: unknown, rawRowId: unknown, rawBody: unknown) {
    const id = lpsUuidSchema.parse(rawId);
    const rowId = lpsUuidSchema.parse(rawRowId);
    const body = lpsSourceResolutionWriteSchema.parse(rawBody);
    return this.run(context, 'lps.edit', LPS_AUDIT_ROUTES.sourceResolutions, (tx) => {
      // run() already verified the cookie actor against the locked account, organisation and live matrix.
      // Check the editor's expected actor before either replay lookup or append.
      const actor = context.actor;
      if (
        body.expectedAccountId !== actor.id ||
        body.expectedOrganizationId !== actor.organizationId ||
        body.expectedRole !== actor.role
      ) {
        const locale = actor.locale === 'en' || actor.locale === 'ru' ? actor.locale : 'kk';
        throw new LpsScopeDenied('lps_evidence_session_changed', decisionSessionChanged[locale]);
      }
      return appendLpsResolution(tx, context, id, rowId, body);
    });
  }
  listCompanies(context: Context, rawQuery: unknown) {
    const query = lpsCompanyQuerySchema.parse(rawQuery);
    return this.run(context, 'lps.read', LPS_AUDIT_ROUTES.companies, async (tx) => {
      const match = query.q ? sql`and name ilike ${`%${escapeLpsLike(query.q)}%`}` : sql``;
      const total = await tx.execute<{ count: number }>(
        sql`select count(*)::int count from lps_company where deleted_at is null ${match}`,
      );
      const page = await tx.execute<{ id: string }>(
        sql`select id from lps_company where deleted_at is null ${match} order by name,id limit ${query.limit} offset ${query.offset}`,
      );
      const companies = await readLpsCompanies(
        tx,
        page.rows.map((row) => row.id),
        query.locale,
      );
      return lpsCompanyListSchema.parse({
        total: total.rows[0]!.count,
        offset: query.offset,
        limit: query.limit,
        items: page.rows.map((row) => companies.get(row.id)),
      });
    });
  }
  readCompany(context: Context, rawId: unknown, locale = 'kk') {
    const id = lpsUuidSchema.parse(rawId);
    return this.run(context, 'lps.read', LPS_AUDIT_ROUTES.company, (tx) => this.company(tx, id, locale));
  }
  dashboard(context: Context, rawQuery: unknown, locale = 'kk') {
    const filters = lpsFiltersSchema.parse(rawQuery);
    return this.run(context, 'lps.dashboard', LPS_AUDIT_ROUTES.dashboard, async (tx) => {
      const counts = await lpsDashboardCounts(tx, filters);
      const references = await readLpsReferences(
        tx,
        counts.flatMap((row) => (row.id ? [row.id] : [])),
      );
      const buckets = (kind: 'status' | 'region' | 'group') =>
        counts
          .filter((row) => row.kind === kind)
          .map((row) => ({ reference: row.id ? references.get(row.id)! : null, count: row.count }))
          .sort((a, b) =>
            a.reference === null
              ? 1
              : b.reference === null
                ? -1
                : compareLpsReferences(locale)(a.reference, b.reference),
          );
      return lpsDashboardSchema.parse({
        totalEntries: counts.find((row) => row.kind === 'total')!.count,
        totalCompanies: counts.find((row) => row.kind === 'company')!.count,
        statuses: buckets('status'),
        regions: buckets('region'),
        commodityGroups: buckets('group').map(({ reference, count }) => {
          if (!reference) return { reference: null, count };
          const { parent: _, ...base } = reference;
          return { reference: base, count };
        }),
      });
    });
  }
  createCompany(context: Context, raw: unknown) {
    const input = lpsCompanyWriteSchema.parse(raw);
    return this.run(context, 'lps.edit', LPS_AUDIT_ROUTES.companies, async (tx) => {
      await this.choices(
        tx,
        input.countryIds.map((id) => ({ id, dictionary: 'country', prior: false })),
      );
      const result = await tx.execute<{ id: string }>(
        sql`insert into lps_company(name,created_by,updated_by) values(${input.name},${context.actor.id},${context.actor.id}) returning id`,
      );
      const id = result.rows[0]!.id;
      await this.saveCountries(tx, id, input);
      const after = await this.company(tx, id);
      await this.record(tx, context, 'lps_company', id, null, after, 'create');
      return after;
    });
  }
  updateCompany(context: Context, rawId: unknown, raw: unknown) {
    const id = lpsUuidSchema.parse(rawId),
      input = lpsCompanyWriteSchema.parse(raw);
    return this.run(context, 'lps.edit', LPS_AUDIT_ROUTES.company, async (tx) => {
      await tx.execute(sql`select id from lps_company where id=${id} for update`);
      const before = await this.company(tx, id);
      const affected = await tx.execute<{ id: string }>(
        sql`select id from lps_entry where lps_company_id=${id} and deleted_at is null order by id for update`,
      );
      const beforeEntries = await readLpsEntries(
        tx,
        affected.rows.map((row) => row.id),
        'kk',
      );
      await this.choices(
        tx,
        input.countryIds.map((countryId) => ({
          id: countryId,
          dictionary: 'country',
          prior: before.countries.some((value) => value.id === countryId),
        })),
      );
      const now = new Date().toISOString();
      await tx.execute(
        sql`update lps_company set name=${input.name},updated_by=${context.actor.id},updated_at=${now}::timestamptz where id=${id}`,
      );
      await this.saveCountries(tx, id, input);
      await tx.execute(
        sql`update lps_entry set updated_by=${context.actor.id},updated_at=${now}::timestamptz where lps_company_id=${id} and deleted_at is null`,
      );
      const after = await this.company(tx, id);
      await this.record(tx, context, 'lps_company', id, before, after, 'update');
      const afterEntries = await readLpsEntries(
        tx,
        affected.rows.map((row) => row.id),
        'kk',
      );
      for (let index = 0; index < affected.rows.length; index += 1000)
        await tx.insert(auditEntries).values(
          affected.rows.slice(index, index + 1000).map((row) => ({
            userId: context.actor.id,
            organizationId: context.actor.organizationId,
            action: 'lps.edit',
            objectType: 'lps_entry',
            objectId: row.id,
            ip: context.ip,
            diff: { operation: 'update', before: beforeEntries.get(row.id), after: afterEntries.get(row.id) },
          })),
        );
      return after;
    });
  }
  private async saveCountries(tx: Database, id: string, input: LpsCompanyWrite) {
    await tx.execute(sql`delete from lps_company_country where lps_company_id=${id}`);
    if (input.countryIds.length)
      await tx.execute(
        sql`insert into lps_company_country(lps_company_id,country_id) select ${id}::uuid,unnest(${sql.param(input.countryIds)}::uuid[])`,
      );
  }
  deleteCompany(context: Context, rawId: unknown) {
    const id = lpsUuidSchema.parse(rawId);
    return this.run(context, 'lps.edit', LPS_AUDIT_ROUTES.company, async (tx) => {
      await tx.execute(sql`select id from lps_company where id=${id} for update`);
      const before = await this.company(tx, id);
      const active = await tx.execute(
        sql`select id from lps_entry where lps_company_id=${id} and deleted_at is null limit 1`,
      );
      if (active.rows.length) throw companyInUse();
      const now = new Date().toISOString();
      await tx.execute(
        sql`update lps_company set deleted_at=${now}::timestamptz,deleted_by=${context.actor.id},updated_at=${now}::timestamptz,updated_by=${context.actor.id} where id=${id}`,
      );
      await this.record(
        tx,
        context,
        'lps_company',
        id,
        before,
        { ...before, deletedAt: now, deletedBy: context.actor.id, updatedAt: now, updatedBy: context.actor.id },
        'delete',
      );
    });
  }
  // LPS-03: an outside company and its project are one save. A rejected project rolls back the company and both audit events.
  private async resolveEntryCompany(tx: Database, context: Context, submission: LpsEntrySubmission): Promise<LpsEntryWrite> {
    if ('companyId' in submission) return submission;
    const { outsideCompanyName, ...entry } = submission;
    const inserted = await tx.execute<{id:string}>(sql`insert into lps_company(name,created_by,updated_by)
      values(${outsideCompanyName},${context.actor.id},${context.actor.id}) returning id`);
    const companyId=inserted.rows[0]!.id;
    await this.record(tx, context, 'lps_company', companyId, null, await this.company(tx, companyId), 'create');
    return {...entry, companyId};
  }
  createEntry(context: Context, raw: unknown, attach?:RegisterLpsAttachment) {
    const submission = lpsEntrySubmissionSchema.parse(raw);
    return this.run(context, 'lps.edit', LPS_AUDIT_ROUTES.entries, async (tx, policy, queue) => {
      const input = await this.resolveEntryCompany(tx, context, submission);
      await tx.execute(sql`select id from lps_company where id=${input.companyId} for update`);
      await this.company(tx, input.companyId);
      let sourceTypeId = input.sourceTypeId;
      if (!sourceTypeId) {
        const defaultType = await tx.execute<{ id: string }>(
          sql`select de.id from dictionary_entry de join dictionary d on d.id=de.dictionary_id where d.code='programme' and de.code='LPS' and de.retired_at is null`,
        );
        sourceTypeId = defaultType.rows[0]?.id;
        if (!sourceTypeId) throw new ProblemException(503, 'lps_default_unavailable', 'Справочник LPS ещё не настроен');
      }
      await this.entryChoices(tx, policy, context.actor, input, sourceTypeId, null);
      if (input.locations.some((value) => value.id) || input.contacts.some((value) => value.id)) throw childScope();
      const result = await tx.execute<{
        id: string;
      }>(sql`insert into lps_entry(lps_company_id,source_type_id,scope_description,status_id,localization_potential,manufacturer_profile_id,planned_launch,comment,investment_usd,new_jobs,last_updated_on,created_by,updated_by)
        values(${input.companyId},${sourceTypeId},${input.scopeDescription},${input.statusId},${input.potential ?? null},${input.manufacturerProfileId ?? null},${input.plannedLaunch},${input.comment},${input.investmentUsd}::numeric,${input.newJobs},${input.lastUpdatedOn}::date,${context.actor.id},${context.actor.id}) returning id`);
      const id = result.rows[0]!.id;
      await this.saveChildren(tx, id, input);
      const row = await this.entry(tx,id);
      const after = attach ? {...row, attachment:await attach(tx,queue,id)} : row;
      await this.record(tx, context, 'lps_entry', id, null, after, 'create');
      return projectLpsStaffEntry(after, canReadInternalProfileLink(policy, context.actor.role));
    });
  }
  updateEntry(context: Context, rawId: unknown, raw: unknown, attach?:RegisterLpsAttachment) {
    const id = lpsUuidSchema.parse(rawId),
      submission = lpsEntrySubmissionSchema.parse(raw);
    return this.run(context, 'lps.edit', LPS_AUDIT_ROUTES.entry, async (tx, policy, queue) => {
      const input = await this.resolveEntryCompany(tx, context, submission);
      // Advisory serialization makes the initial company-ID lookup stable; parent locks precede entry locks.
      const old = await tx.execute<{ companyId: string }>(
        sql`select lps_company_id "companyId" from lps_entry where id=${id} and deleted_at is null`,
      );
      if (!old.rows[0]) throw notFound();
      await tx.execute(
        sql`select id from lps_company where id=any(${sql.param([old.rows[0].companyId, input.companyId].sort())}::uuid[]) order by id for update`,
      );
      await this.company(tx, input.companyId);
      await tx.execute(sql`select id from lps_entry where id=${id} for update`);
      const before = await this.entry(tx, id),
        sourceTypeId = input.sourceTypeId ?? before.sourceType.id;
      const profileId = input.manufacturerProfileId === undefined
        ? before.company.id === input.companyId ? before.manufacturerProfileId ?? null : null
        : input.manufacturerProfileId;
      await this.entryChoices(tx, policy, context.actor, input, sourceTypeId, before);
      const ownedLocations = new Set(before.locations.map((value) => value.id)),
        ownedContacts = new Set(before.contacts.map((value) => value.id));
      if (
        input.locations.some((value) => value.id && !ownedLocations.has(value.id)) ||
        input.contacts.some((value) => value.id && !ownedContacts.has(value.id))
      )
        throw childScope();
      await tx.execute(
        sql`update lps_entry set lps_company_id=${input.companyId},source_type_id=${sourceTypeId},scope_description=${input.scopeDescription},status_id=${input.statusId},localization_potential=${input.potential === undefined ? before.potential ?? null : input.potential},manufacturer_profile_id=${profileId},planned_launch=${input.plannedLaunch},comment=${input.comment},investment_usd=${input.investmentUsd}::numeric,new_jobs=${input.newJobs},last_updated_on=${input.lastUpdatedOn}::date,updated_at=clock_timestamp(),updated_by=${context.actor.id} where id=${id}`,
      );
      await this.saveChildren(tx, id, input);
      const row = await this.entry(tx,id);
      const after = attach ? {...row, attachment:await attach(tx,queue,id)} : row;
      await this.record(tx, context, 'lps_entry', id, before, after, 'update');
      return projectLpsStaffEntry(after, canReadInternalProfileLink(policy, context.actor.role));
    });
  }
  private async entryChoices(
    tx: Database,
    policy: PolicyEngine,
    actor: AuthUser,
    input: LpsEntryWrite,
    sourceTypeId: string,
    before: Awaited<ReturnType<LpsService['entry']>> | null,
  ) {
    // GEN-08/LPS-09: authorize the requested operation without consulting the hidden link.
    if (before ? input.manufacturerProfileId !== undefined || input.companyId !== before.company.id : input.manufacturerProfileId != null) {
      this.requireProfileSelection(policy, actor);
    }
    if (input.manufacturerProfileId && !(await tx.execute(sql`
      select p.id from manufacturer_profile p join organizations o on o.id=p.organization_id
      where p.id=${input.manufacturerProfileId} and o.type='manufacturer' for key share of p, o`)).rows.length)
      throw new ProblemException(400, 'validation', 'Профиль производителя не найден');
    const choices = [
      { id: sourceTypeId, dictionary: 'programme', prior: sourceTypeId === before?.sourceType.id },
      { id: input.statusId, dictionary: 'lps_status', prior: input.statusId === before?.status.id },
      ...input.commodityTypeIds.map((id) => ({
        id,
        dictionary: 'commodity_type',
        prior: before?.commodityTypes.some((value) => value.id === id) ?? false,
      })),
      ...input.locations.flatMap((location) =>
        location.regionId
          ? [
              {
                id: location.regionId,
                dictionary: 'region',
                prior:
                  before?.locations.some(
                    (value) => value.id === location.id && value.region?.id === location.regionId,
                  ) ?? false,
              },
            ]
          : [],
      ),
    ];
    await this.choices(tx, choices);
  }
  private async saveChildren(tx: Database, entryId: string, input: LpsEntryWrite) {
    await tx.execute(sql`delete from lps_entry_commodity where lps_entry_id=${entryId}`);
    if (input.commodityTypeIds.length)
      await tx.execute(
        sql`insert into lps_entry_commodity(lps_entry_id,commodity_type_id) select ${entryId}::uuid,unnest(${sql.param(input.commodityTypeIds)}::uuid[])`,
      );
    // Preserve confirmed child identities, while replacing their ordered business values atomically.
    await tx.execute(sql`delete from lps_location where lps_entry_id=${entryId}`);
    for (let index = 0; index < input.locations.length; index += 1000) {
      const locations = input.locations.slice(index, index + 1000);
      await tx.execute(sql`insert into lps_location(id,lps_entry_id,city,region_id,sort_order)
        select coalesce(id,uuidv7()),${entryId}::uuid,city,region,ordinality+${index}-1
        from unnest(${sql.param(locations.map((value) => value.id))}::uuid[],${sql.param(locations.map((value) => value.city))}::text[],${sql.param(locations.map((value) => value.regionId))}::uuid[])
        with ordinality v(id,city,region,ordinality)`);
    }
    await tx.execute(
      sql`delete from lps_contact_email where lps_contact_id in(select id from lps_contact where lps_entry_id=${entryId})`,
    );
    await tx.execute(
      sql`delete from lps_contact_phone where lps_contact_id in(select id from lps_contact where lps_entry_id=${entryId})`,
    );
    await tx.execute(sql`delete from lps_contact where lps_entry_id=${entryId}`);
    const contactIds = new Map<number, string>();
    for (let index = 0; index < input.contacts.length; index += 1000) {
      const contacts = input.contacts.slice(index, index + 1000);
      const result = await tx.execute<{
        id: string;
        order: number;
      }>(sql`insert into lps_contact(id,lps_entry_id,full_name,role_title,sort_order)
        select coalesce(id,uuidv7()),${entryId}::uuid,name,title,ordinality+${index}-1
        from unnest(${sql.param(contacts.map((value) => value.id))}::uuid[],${sql.param(contacts.map((value) => value.fullName))}::text[],${sql.param(contacts.map((value) => value.roleTitle))}::text[])
        with ordinality v(id,name,title,ordinality) returning id,sort_order "order"`);
      result.rows.forEach((row) => contactIds.set(row.order, row.id));
    }
    for (const field of ['emails', 'phones'] as const) {
      const methods = input.contacts.flatMap((contact, index) =>
        contact[field].map((value, order) => ({ id: contactIds.get(index)!, value, order })),
      );
      for (let index = 0; index < methods.length; index += 1000) {
        const batch = methods.slice(index, index + 1000);
        const table = field === 'emails' ? sql`lps_contact_email` : sql`lps_contact_phone`;
        const column = field === 'emails' ? sql`email` : sql`phone`;
        await tx.execute(sql`insert into ${table}(lps_contact_id,${column},sort_order)
          select id,value,position from unnest(${sql.param(batch.map((value) => value.id))}::uuid[],${sql.param(batch.map((value) => value.value))}::text[],${sql.param(batch.map((value) => value.order))}::int[]) v(id,value,position)`);
      }
    }
  }
  deleteEntry(context: Context, rawId: unknown) {
    const id = lpsUuidSchema.parse(rawId);
    return this.run(context, 'lps.edit', LPS_AUDIT_ROUTES.entry, async (tx) => {
      const raw = await tx.execute<{ companyId: string }>(
        sql`select lps_company_id "companyId" from lps_entry where id=${id} and deleted_at is null`,
      );
      if (!raw.rows[0]) throw notFound();
      await tx.execute(sql`select id from lps_company where id=${raw.rows[0].companyId} for update`);
      await tx.execute(sql`select id from lps_entry where id=${id} for update`);
      const before = await this.entry(tx, id),
        now = new Date().toISOString();
      await tx.execute(
        sql`update lps_entry set deleted_at=${now}::timestamptz,deleted_by=${context.actor.id},updated_at=${now}::timestamptz,updated_by=${context.actor.id} where id=${id}`,
      );
      await this.record(
        tx,
        context,
        'lps_entry',
        id,
        before,
        { ...before, deletedAt: now, deletedBy: context.actor.id, updatedAt: now, updatedBy: context.actor.id },
        'delete',
      );
    });
  }
}
