import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { ProblemException } from '../../common/problem.js';
import type { AuthUser } from '../auth/auth.types.js';
import { replaceSnapshot, recordClock, type NativeSnapshot } from '../imbc-records/imbc-records-store.js';
import {
  normalizeSurveyRecord,
  surveyClock,
  surveyViews,
  type SurveyStoredRecord,
} from '../site-survey/survey-store.js';
import { binChecksum, type SourceKind } from './workbook.js';
import { addDecimal, sha, type ManufacturerPlan, type LpsPlan, type ResolvedRow } from './import-plan.js';
import { writeMigratedAgar } from './migrated-agar.js';
const conflict = () =>
  new ProblemException(
    409,
    'migration_target_exists',
    'Целевая запись уже существует. Автоматическое объединение запрещено.',
  );
async function target(
  tx: Database,
  batchId: string,
  kind: string,
  key: string,
  id: string,
  organizationId: string | null,
  payload: unknown,
  sourceRows: string[],
) {
  const link = (
    await tx.execute<{
      id: string;
    }>(sql`insert into import_target(batch_id,target_kind,scope_key,target_id,organization_id,payload_sha256)
  values(${batchId},${kind},${key},${id},${organizationId},${sha(payload)}) returning id`)
  ).rows[0]!.id;
  for (const rowId of [...new Set(sourceRows)].sort())
    await tx.execute(sql`insert into import_source_link(row_id,batch_id,target_id)values(${rowId},${batchId},${link})`);
}
/** Accepted one-time load is atomic. Existing producer/staff rows are never overwritten or merged by name/code. */
export async function applyInitialTargets(
  tx: Database,
  actor: AuthUser,
  batchId: string,
  kind: SourceKind,
  rows: ResolvedRow[],
  ip: string | null,
) {
  let companies = 0,
    products = 0,
    entries = 0;
  if (kind === 'manufacturer') {
    const groups = new Map<string, ResolvedRow[]>();
    for (const r of rows)
      if (r.plan.manufacturer) {
        const bin = r.plan.manufacturer.company.bin,
          g = groups.get(bin) ?? [];
        g.push(r);
        groups.set(bin, g);
      }
    for (const [bin, source] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
      await tx.execute(sql`select pg_advisory_xact_lock(2146711107,hashtext(${bin}))`);
      if ((await tx.execute(sql`select 1 from organizations where bin=${bin} for no key update`)).rows.length)
        throw conflict();
      const p = source[0]!.plan.manufacturer!,
        company = p.company;
      const org = (
        await tx.execute<{ id: string }>(
          sql`insert into organizations(type,name,bin)values('manufacturer',${company.legalName},${bin})returning id`,
        )
      ).rows[0]!.id;
      const profile = (
        await tx.execute<{
          id: string;
        }>(sql`insert into manufacturer_profile(organization_id,status,source,migrated,bin_check_digit_valid,migration_flags)
    values(${org},'draft','migration',true,${binChecksum(bin)},${JSON.stringify({ sourceBatchId: batchId, sourceRows: source.map((r) => r.row), issues: [...new Set(source.flatMap((r) => r.raw.flags))] })}::jsonb)returning id`)
      ).rows[0]!.id;
      const scope = { profileId: profile, organizationId: org, organizationName: company.legalName };
      const revisions = (
        await tx.execute<{ id: string; kind: string }>(
          sql`select r.id,s.kind from profile_section s join section_revision r on r.id=s.working_revision_id and r.organization_id=s.organization_id where s.profile_id=${profile} order by s.kind for no key update of r`,
        )
      ).rows;
      const revision = (kind: string) => revisions.find((r) => r.kind === kind)!.id;
      await tx.execute(
        sql`update section_revision set origin='migration' where id=any(${sql.param(revisions.map((r) => r.id))}::uuid[])`,
      );
      const main = (
        await tx.execute<{
          id: string;
        }>(sql`update main_information set legal_name=${company.legalName},name_en=${company.nameEn},company_phone=${company.companyPhone},contact_email=${company.companyEmail},
    website=${company.website},unified_register_registered=${company.registerRegistered},unified_register_first_inclusion_on=${company.registerIncludedOn}::date
    where section_revision_id=${revision('main_information')} and organization_id=${org} returning id`)
      ).rows[0]!.id;
      await tx.execute(
        sql`insert into main_source_pin(main_information_id,organization_id,adata_state)values(${main},${org},'not_requested')`,
      );
      for (const [field, value] of [
        ['companyPhone', company.companyPhone],
        ['contactEmail', company.companyEmail],
      ])
        await tx.execute(sql`
    insert into main_contact_ownership(main_information_id,organization_id,field,owner,value)values(${main},${org},${field},${value === null ? 'unclaimed' : 'legacy_unknown'},${value})`);
      const sites = new Map<string, string>();
      for (const [position, site] of company.sites.entries()) {
        const identity = (
          await tx.execute<{ id: string }>(
            sql`insert into production_site_identity(profile_id,organization_id)values(${profile},${org})returning id`,
          )
        ).rows[0]!.id;
        sites.set(site.scopeKey, identity);
        await tx.execute(
          sql`insert into production_site(main_information_id,organization_id,identity_id,address,city,region_id,position_in_list)values(${main},${org},${identity},${site.address},${site.city},${site.regionId},${position})`,
        );
        await tx.execute(sql`insert into main_site_ownership(main_information_id,organization_id,identity_id,address_owner,city_owner,region_owner,deleted)
     values(${main},${org},${identity},'legacy_unknown',${site.city ? 'legacy_unknown' : 'unclaimed'},${site.regionId ? 'legacy_unknown' : 'unclaimed'},false)`);
      }
      for (const [position, contact] of company.contacts.entries()) {
        if (contact.emails.length > 1 || contact.phones.length > 1)
          throw new ProblemException(
            409,
            'migration_contact_ambiguous',
            'Связь контактных методов требует решения SME.',
          );
        await tx.execute(sql`insert into contact(section_revision_id,organization_id,full_name,position,email,phone,is_focal_point,position_in_list)
     values(${revision('contacts')},${org},${contact.fullName},${contact.roleTitle},${contact.emails[0] ?? null},${contact.phones[0] ?? null},${contact.focal},${position})`);
      }
      await target(
        tx,
        batchId,
        'manufacturer_profile',
        bin,
        profile,
        org,
        company,
        source.map((r) => r.id),
      );
      companies++;
      const acceptance = (
        await tx.execute<{ id: string }>(
          sql`select id from import_attestation where batch_id=${batchId} and kind='imbc_acceptance'`,
        )
      ).rows[0]!.id;
      for (const row of source)
        for (const operator of [...new Set(row.plan.manufacturer!.cooperationOperatorIds)]) {
          const id = (
            await tx.execute<{
              id: string;
            }>(sql`insert into import_cooperation_fact(batch_id,row_id,profile_id,organization_id,operator_organization_id,accepted_attestation_id)
     values(${batchId},${row.id},${profile},${org},${operator},${acceptance})returning id`)
          ).rows[0]!.id;
          await target(
            tx,
            batchId,
            'migration_cooperation_fact',
            bin + ':' + row.row + ':' + operator,
            id,
            org,
            { operator, source: 'migration', confirmed: true },
            [row.id],
          );
        }
      const productGroups = new Map<string, { plan: ManufacturerPlan['products'][number]; rows: string[] }>();
      for (const row of source)
        for (const product of row.plan.manufacturer!.products) {
          const found = productGroups.get(product.scopeKey);
          if (found) found.rows.push(row.id);
          else productGroups.set(product.scopeKey, { plan: product, rows: [row.id] });
        }
      let position = 0;
      for (const [key, { plan: product, rows: sourceIds }] of productGroups) {
        const identity = (
          await tx.execute<{ id: string }>(
            sql`insert into product_line_identity(profile_id,organization_id)values(${profile},${org})returning id`,
          )
        ).rows[0]!.id;
        const id = (
          await tx.execute<{
            id: string;
          }>(sql`insert into product_line(section_revision_id,organization_id,identity_id,name_en,name_ru,commodity_type_id,tn_ved_code,tn_ved_entry_id,production_site_identity_id,source,position_in_list)
     values(${revision('products')},${org},${identity},${product.nameEn},${product.nameRu},${product.commodityTypeId},${product.tnved?.code ?? null},${product.tnved?.entryId ?? null},${product.siteScopeKey ? sites.get(product.siteScopeKey)! : null},'migration',${position++})returning id`)
        ).rows[0]!.id;
        for (const [n, c] of product.kpved.entries())
          await tx.execute(
            sql`insert into product_line_kpved(product_line_id,organization_id,code,source_name,kpved_entry_id,position_in_list)values(${id},${org},${c.code},${c.sourceName},${c.entryId},${n})`,
          );
        await target(tx, batchId, 'product_line_identity', bin + ':' + key, identity, org, product, sourceIds);
        products++;
        if (product.agar) {
          const record = await writeMigratedAgar(tx, actor, scope, identity, product.agar, ip);
          await target(tx, batchId, 'agar_cdp_record', bin + ':' + key, record, org, product.agar, sourceIds);
        }
        if (product.programmeId || product.priorityId) {
          const at = await recordClock(tx, null);
          const after: NativeSnapshot = {
            row: {
              product_line_identity_id: identity,
              profile_id: profile,
              organization_id: org,
              recorded_by: null,
              source: 'migration',
              created_at: at,
              updated_at: at,
              programme_id: product.programmeId,
              priority_id: product.priorityId,
            },
            sources: [],
            eoiEvents: [],
          };
          await replaceSnapshot(tx, {
            scope,
            kind: 'product_context',
            id: identity,
            actorId: actor.id,
            ip,
            before: null,
            after,
            idempotencyKey: randomUUID(),
            requestFingerprint: sha(after),
          });
        }
      }
      const engagements = source
        .map((r) => r.plan.manufacturer!.engagement)
        .filter((p): p is NonNullable<ManufacturerPlan['engagement']> => p !== null);
      if (engagements.length) {
        if (new Set(engagements.map(sha)).size > 1)
          throw new ProblemException(
            409,
            'migration_engagement_conflict',
            'Противоречивые факты engagement требуют решения SME.',
          );
        const e = engagements[0]!,
          at = await recordClock(tx, null),
          after: NativeSnapshot = {
            row: {
              profile_id: profile,
              organization_id: org,
              receipt_confirmed: e.receiptConfirmed,
              response: e.response,
              response_summary: e.summary,
              ready_for_site_visit: e.readyForSiteVisit,
              added_to_imbc_year: e.addedYear,
              folder_url: e.folderUrl,
              recorded_by: null,
              source: 'migration',
              created_at: at,
              updated_at: at,
            },
            sources: e.sourceEntryIds.map((id) => ({ profile_id: profile, organization_id: org, source_entry_id: id })),
            eoiEvents: [...new Set(e.eoiDates)]
              .sort()
              .map((sentOn) => ({
                id: randomUUID(),
                profile_id: profile,
                organization_id: org,
                sent_on: sentOn,
                recorded_by: null,
                source: 'migration',
                created_at: at,
                updated_at: at,
              })),
          };
        await replaceSnapshot(tx, {
          scope,
          kind: 'engagement',
          id: profile,
          actorId: actor.id,
          ip,
          before: null,
          after,
          idempotencyKey: randomUUID(),
          requestFingerprint: sha(after),
        });
      }
      const notes = new Map<string, { plan: ManufacturerPlan['notes'][number]; rows: string[] }>(),
        surveys = new Map<string, { plan: ManufacturerPlan['surveys'][number]; rows: string[] }>();
      const certificates = new Map<string, { plan: ManufacturerPlan['certificates'][number]; rows: string[] }>();
      for (const row of source)
        for (const claim of row.plan.manufacturer!.certificates) {
          const prior = certificates.get(claim.scopeKey);
          if (prior && sha(prior.plan) !== sha(claim)) throw conflict();
          if (prior) prior.rows.push(row.id);
          else certificates.set(claim.scopeKey, { plan: claim, rows: [row.id] });
        }
      for (const [key, { plan: claim, rows: sourceIds }] of certificates) {
        const identity = (
          await tx.execute<{ id: string }>(
            sql`insert into certificate_identity(profile_id,organization_id)values(${profile},${org})returning id`,
          )
        ).rows[0]!.id;
        const id = (
          await tx.execute<{
            id: string;
          }>(sql`insert into certificate(section_revision_id,organization_id,identity_id,"group",certificate_type_id,custom_type_name)
     values(${revision('certificates')},${org},${identity},${claim.group},${claim.typeId},${claim.customTypeName})returning id`)
        ).rows[0]!.id;
        for (const productKey of claim.productScopeKeys) {
          const product = (
            await tx.execute<{
              id: string;
            }>(sql`select p.id from import_target t join product_line p on p.identity_id=t.target_id and p.organization_id=t.organization_id
     where t.batch_id=${batchId} and t.target_kind='product_line_identity' and t.scope_key=${bin + ':' + productKey} and p.section_revision_id=${revision('products')}`)
          ).rows[0]!.id;
          await tx.execute(
            sql`insert into product_line_certificate(product_line_id,organization_id,certificate_identity_id)values(${product},${org},${identity})`,
          );
        }
        await target(tx, batchId, 'certificate_identity', bin + ':' + key, identity, org, claim, sourceIds);
      }
      for (const row of source) {
        for (const note of row.plan.manufacturer!.notes) {
          const prior = notes.get(note.scopeKey);
          if (prior && sha(prior.plan) !== sha(note)) throw conflict();
          if (prior) prior.rows.push(row.id);
          else notes.set(note.scopeKey, { plan: note, rows: [row.id] });
        }
        for (const survey of row.plan.manufacturer!.surveys) {
          const prior = surveys.get(survey.scopeKey);
          if (prior && sha(prior.plan) !== sha(survey)) throw conflict();
          if (prior) prior.rows.push(row.id);
          else surveys.set(survey.scopeKey, { plan: survey, rows: [row.id] });
        }
      }
      for (const [key, { plan: note, rows: sourceIds }] of notes) {
        const id = randomUUID(),
          at = await recordClock(tx, null),
          after: NativeSnapshot = {
            row: {
              id,
              profile_id: profile,
              organization_id: org,
              author_id: null,
              kind: note.kind,
              body: note.body,
              created_at: at,
              updated_at: at,
              source: 'migration',
            },
            sources: [],
            eoiEvents: [],
          };
        await replaceSnapshot(tx, {
          scope,
          kind: 'note',
          id,
          actorId: actor.id,
          ip,
          before: null,
          after,
          idempotencyKey: randomUUID(),
          requestFingerprint: sha(after),
        });
        await target(tx, batchId, 'imbc_note', bin + ':' + key, id, org, note, sourceIds);
      }
      for (const [key, { plan: survey, rows: sourceIds }] of surveys) {
        const id = randomUUID(),
          at = await surveyClock(tx, null);
        const after = await normalizeSurveyRecord(tx, {
          id,
          profile_id: profile,
          organization_id: org,
          visit_started_on: survey.visitStartedOn,
          visit_ended_on: survey.visitEndedOn,
          result: survey.result,
          file_object_id: null,
          file_version_id: null,
          expires_on: null,
          comment: survey.comment,
          source: 'migration',
          recorded_by: null,
          recorded_at: at,
          updated_at: at,
        } as SurveyStoredRecord);
        const [view] = await surveyViews(tx, { ...scope, profileStatus: 'draft' }, [after]),
          operationId = randomUUID(),
          fingerprint = sha(after);
        const audit = (
          await tx.execute<{
            id: string;
          }>(sql`insert into audit_entries(at,user_id,organization_id,action,object_type,object_id,outcome,diff,ip)values(${at}::timestamptz,${actor.id},${org},'site_survey.legacy_import','site_survey_record',${id},'ok',
      ${JSON.stringify({ operationId, actor: { type: 'user', id: actor.id }, before: null, after, beforeView: null, afterView: view, requestFingerprint: fingerprint })}::jsonb,${ip}::inet)returning id`)
        ).rows[0]!.id;
        await tx.execute(sql`insert into site_survey_operation(id,survey_record_id,profile_id,organization_id,actor_id,action,idempotency_key,request_fingerprint,audit_entry_id,before_record_hash,after_record_hash)
      values(${operationId},${id},${profile},${org},${actor.id},'site_survey.legacy_import',${randomUUID()},${fingerprint},${audit},null,'derive')`);
        await tx.execute(sql`select set_config('imbc.site_survey_operation_id',${operationId},true)`);
        await tx.execute(
          sql`insert into site_survey_record select * from jsonb_populate_record(null::site_survey_record,${JSON.stringify(after)}::jsonb)`,
        );
        await target(tx, batchId, 'site_survey_record', bin + ':' + key, id, org, survey, sourceIds);
      }
    }
  } else {
    await tx.execute(sql`select pg_advisory_xact_lock(2146711110,0)`);
    const companyGroups = new Map<string, { plan: LpsPlan; rows: string[] }>(),
      entryGroups = new Map<string, { plan: LpsPlan; allocations: LpsPlan[]; rows: string[] }>();
    for (const row of rows)
      for (const entry of row.plan.lps) {
        const c = companyGroups.get(entry.companyKey);
        if (c) c.rows.push(row.id);
        else companyGroups.set(entry.companyKey, { plan: entry, rows: [row.id] });
        const key = entry.companyKey + ':' + entry.scopeKey,
          e = entryGroups.get(key);
        if (e) {
          e.rows.push(row.id);
          e.allocations.push(entry);
        } else entryGroups.set(key, { plan: entry, allocations: [entry], rows: [row.id] });
      }
    const companyIds = new Map<string, string>();
    for (const [key, { plan: c, rows: sourceIds }] of companyGroups) {
      const id = (
        await tx.execute<{ id: string }>(
          sql`insert into lps_company(name,created_by,updated_by)values(${c.companyName},${actor.id},${actor.id})returning id`,
        )
      ).rows[0]!.id;
      companyIds.set(key, id);
      for (const country of c.countryIds)
        await tx.execute(sql`insert into lps_company_country(lps_company_id,country_id)values(${id},${country})`);
      await target(
        tx,
        batchId,
        'lps_company',
        key,
        id,
        null,
        { name: c.companyName, countryIds: c.countryIds },
        sourceIds,
      );
      companies++;
    }
    for (const [key, { plan: e, allocations, rows: sourceIds }] of entryGroups) {
      const investment = allocations.map((a) => a.investmentAllocation).filter((v): v is string => v !== null),
        jobs = allocations.map((a) => a.jobsAllocation).filter((v): v is number => v !== null);
      const investmentValue = investment.length ? addDecimal(investment) : null,
        jobsValue = jobs.length ? jobs.reduce((sum, n) => sum + n, 0) : null;
      if (jobsValue !== null && jobsValue > 2147483647)
        throw new ProblemException(
          409,
          'migration_jobs_overflow',
          'Количество рабочих мест превышает допустимое значение.',
        );
      const id = (
        await tx.execute<{
          id: string;
        }>(sql`insert into lps_entry(lps_company_id,source_type_id,scope_description,status_id,planned_launch,comment,investment_usd,new_jobs,last_updated_on,migration_key,created_by,updated_by)
    values(${companyIds.get(e.companyKey)!},${e.sourceTypeId},${e.scopeDescription},${e.statusId},${e.plannedLaunch},${e.comment},${investmentValue}::numeric,${jobsValue},${e.lastUpdatedOn}::date,${batchId + ':' + key},${actor.id},${actor.id})returning id`)
      ).rows[0]!.id;
      for (const commodity of e.commodityTypeIds)
        await tx.execute(
          sql`insert into lps_entry_commodity(lps_entry_id,commodity_type_id)values(${id},${commodity})`,
        );
      for (const [position, location] of e.locations.entries())
        await tx.execute(
          sql`insert into lps_location(lps_entry_id,city,region_id,sort_order)values(${id},${location.city},${location.regionId},${position})`,
        );
      for (const [position, c] of e.contacts.entries()) {
        const contact = (
          await tx.execute<{ id: string }>(
            sql`insert into lps_contact(lps_entry_id,full_name,role_title,sort_order)values(${id},${c.fullName},${c.roleTitle},${position})returning id`,
          )
        ).rows[0]!.id;
        for (const [n, email] of c.emails.entries())
          await tx.execute(
            sql`insert into lps_contact_email(lps_contact_id,email,sort_order)values(${contact},${email},${n})`,
          );
        for (const [n, phone] of c.phones.entries())
          await tx.execute(
            sql`insert into lps_contact_phone(lps_contact_id,phone,sort_order)values(${contact},${phone},${n})`,
          );
      }
      await target(tx, batchId, 'lps_entry', key, id, null, { ...e, investmentValue, jobsValue }, sourceIds);
      entries++;
    }
  }
  return {
    sourceKind: kind,
    sourceRows: rows.length,
    importedRows: rows.filter((r) => r.plan.outcome === 'imported').length,
    flaggedRows: rows.filter((r) => r.plan.outcome === 'flagged').length,
    rejectedRows: rows.filter((r) => r.plan.outcome === 'rejected').length,
    companies,
    products,
    lpsEntries: entries,
    emails: 0,
  };
}
