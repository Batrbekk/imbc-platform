import { applyAgarRequestGrants } from './agar-request-grants.js';
import { applyForecastIntakeGrants } from './forecast-intake-grants.js';
import { applyTechnicalRequirementsGrants } from './technical-requirements-grants.js';
import { applyExportSubscriptionGrants } from './export-subscription-grants.js';
import { applyInitialImportGrants } from './initial-import-grants.js';
import { applyCatalogGrants } from './catalog-grants.js';
import { applyNdaPublicationGrants } from './nda-publication-grants.js';
import { applyOperatorRequestsGrants } from './operator-requests-grants.js';
import { applyMigrationInvitesGrants } from './migration-invites-grants.js';
import { applyOperatorCooperationGrants } from './operator-cooperation-grants.js';
import {applyFreshnessGrants} from './freshness-grants.js';
import { applyOperatorVisitsGrants } from './operator-visits-grants.js';
import { applyOperatorNotesGrants } from './operator-notes-grants.js';
import { applyAgarCdpGrants } from './agar-cdp-grants.js';
import { applyAgarCdpTier3Grants } from './agar-cdp-tier3-grants.js';
import { applyFileCutoverGrants } from './file-cutover-grants.js';
/**
 * Права роли приложения (`DB_APP_ROLE`, на стенде — `imbc_app`). Выдаются после каждого прогона
 * миграций (`migrate.ts`): новые таблицы получают права, повторный вызов ничего не меняет.
 */
import pg from 'pg';
import { applyImbcRecordsGrants } from './imbc-records-grants.js';

/**
 * Выдача прав — одной транзакцией на одном соединении пула: GRANT на все таблицы и следующие за ним REVOKE
 * у журналов и данных релиза фиксируются вместе. Сбой между ними откатывает всё, и у роли не остаются UPDATE и
 * DELETE на журналах до следующего выката (AUD-02, NOT-18); прежние права остаются как были.
 */
export async function applyAppRoleGrants(pool: pg.Pool, role: string): Promise<void> {
  const name = pg.escapeIdentifier(role);
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    // Table privileges alone cannot resolve public relations when schema USAGE was removed/recreated.
    await client.query(`GRANT USAGE ON SCHEMA public TO ${name}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${name}`);
    // DATA-01: TRUNCATE bypasses row-level frozen-revision triggers and is never an application operation.
    await client.query(`REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM ${name}`);
    // GEN-10: policy rows change only through a release owner, never runtime CRUD or UI.
    const policy = await client.query<{ exists: boolean }>("SELECT to_regclass('policy_rule') IS NOT NULL AS exists");
    if (policy.rows[0]?.exists)
      await client.query(`REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON policy_rule FROM ${name}`);
    if ((await client.query("select to_regprocedure('public.manufacturer_portal_lifecycle(uuid,uuid)') is not null as installed")).rows[0]?.installed)
      await client.query(`grant execute on function public.manufacturer_portal_lifecycle(uuid,uuid) to ${name}`);
    const agarRoster = await client.query<{ exists: boolean }>("SELECT to_regclass('agar_program_participant') IS NOT NULL AS exists");
    if (agarRoster.rows[0]?.exists) {
      // The programme owner imports the approved roster; the runtime can read only public rollup inputs.
      await client.query(`REVOKE ALL PRIVILEGES ON agar_program_participant FROM ${name}`);
      // IMBC-23/24 (0120): the AGAR/CDP register shows when a participant's status changed; source_reference stays owner-only.
      await client.query(`GRANT SELECT (program_year,profile_id,status,updated_at) ON agar_program_participant TO ${name}`);
    }
    // «Оценка IMBC» (0122): приложение только добавляет запись SME к его обследованию; исправлять и удалять оценки и
    // загружать историческую из книги аналитика может только владелец таблицы (import-enrich assessment).
    if ((await client.query("select to_regclass('public.imbc_assessment') is not null installed")).rows[0]?.installed)
      await client.query(`REVOKE UPDATE, DELETE ON imbc_assessment FROM ${name}`);
    if ((await client.query("select to_regclass('public.operator_relation_entries') is not null installed")).rows[0]?.installed) {
      await client.query(`REVOKE UPDATE,DELETE ON operator_company_relations, operator_relation_operations FROM ${name}`);
      await client.query(`REVOKE UPDATE,DELETE ON operator_relation_entries, operator_relation_files FROM ${name}`);
      await client.query(`GRANT UPDATE(body,event_date,cooperation_value,updated_at,deleted_at,version) ON operator_relation_entries TO ${name}`);
      if ((await client.query("select 1 from information_schema.columns where table_schema='public' and table_name='operator_relation_entries' and column_name='engagement_stage'")).rowCount)
        await client.query(`GRANT UPDATE(engagement_stage) ON operator_relation_entries TO ${name}`);
      await client.query(`GRANT UPDATE(entry_id,removed_at) ON operator_relation_files TO ${name}`);
    }
    const registry = await client.query<{ exists: boolean }>(
      "SELECT to_regclass('e_ondiris_record') IS NOT NULL AS exists",
    );
    // Class G supports logical deletion only: preserve company/entry facts and their audit subjects.
    if ((await client.query("select to_regclass('public.lps_project_attachment') is not null ok")).rows[0]?.ok) {
      await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON public.lps_project_attachment FROM ${name}`);
      await client.query(`GRANT UPDATE (file_version_id) ON public.lps_project_attachment TO ${name}`);
    }
    const lps = await client.query<{ exists: boolean }>("SELECT to_regclass('lps_entry') IS NOT NULL AS exists");
    if (lps.rows[0]?.exists) await client.query(`REVOKE DELETE, TRUNCATE ON lps_company, lps_entry FROM ${name}`);
    if (registry.rows[0]?.exists) {
      await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON e_ondiris_record FROM ${name}`);
      await client.query(`GRANT UPDATE(is_current) ON e_ondiris_record TO ${name}`);
      await client.query(`REVOKE DELETE, TRUNCATE ON e_ondiris_sync_scope, e_ondiris_profile_refresh FROM ${name}`);
    }
    if((await client.query("select to_regclass('public.lps_observer_open_project') is not null installed")).rows[0]?.installed){
      await client.query(`REVOKE ALL ON public.lps_observer_open_project FROM ${name}`);
      await client.query(`GRANT SELECT ON public.lps_observer_open_project TO ${name}`);
    }
    const mainSource = await client.query<{ exists: boolean }>(
      "SELECT to_regclass('adata_main_snapshot') IS NOT NULL AS exists",
    );
    if (mainSource.rows[0]?.exists) {
      await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON adata_main_snapshot FROM ${name}`);
      await client.query(`REVOKE DELETE, TRUNCATE ON main_source_refresh_outbox FROM ${name}`);
    }
    const diligence = await client.query<{ exists: boolean }>(
      "SELECT to_regclass('diligence_operation') IS NOT NULL AS exists",
    );
    if (diligence.rows[0]?.exists) {
      await client.query(
        `REVOKE UPDATE, DELETE, TRUNCATE ON diligence_source_snapshot, diligence_operation FROM ${name}`,
      );
      await client.query(`REVOKE DELETE, TRUNCATE ON diligence_refresh_outbox FROM ${name}`);
    }
    const surveys = await client.query<{ exists: boolean }>(
      "SELECT to_regclass('site_survey_operation') IS NOT NULL AS exists",
    );
    if (surveys.rows[0]?.exists) {
      await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON site_survey_operation, site_survey_request FROM ${name}`);
      await client.query(
        `REVOKE DELETE, TRUNCATE ON site_survey_record, site_survey_publication_state, site_survey_notice_outbox FROM ${name}`,
      );
    }
    if((await client.query("select to_regclass('public.sme_planned_inspection_site') is not null as ok")).rows[0]?.ok)
      await client.query(`REVOKE UPDATE,DELETE,TRUNCATE ON public.sme_planned_inspection_site FROM ${name}`);
    if((await client.query("select to_regclass('public.sme_diligence_run') is not null as ok")).rows[0]?.ok)
      await client.query(`REVOKE DELETE,TRUNCATE ON public.sme_diligence_run FROM ${name}`);
    // Решение владельца 30.11.2026: выбор Tier экспертом — одна текущая строка на профиль (upsert), история — в аудите.
    if((await client.query("select to_regclass('public.profile_tier_selection') is not null as ok")).rows[0]?.ok)
      await client.query(`REVOKE DELETE,TRUNCATE ON public.profile_tier_selection FROM ${name}`);
    const surveyPolicyLock = await client.query<{ exists: boolean }>(
      "SELECT to_regprocedure('site_survey_lock_notification_policy()') IS NOT NULL AS exists",
    );
    if (surveyPolicyLock.rows[0]?.exists)
      await client.query(`GRANT EXECUTE ON FUNCTION site_survey_lock_notification_policy() TO ${name}`);
    if ((await client.query("select to_regclass('public.portal_notice') is not null as present")).rows[0]?.present) {
      await client.query(`REVOKE ALL ON portal_notice,portal_notice_preference FROM ${name}`);
      await client.query(`GRANT EXECUTE ON FUNCTION public.portal_notice_page(uuid,uuid,uuid,text,integer,integer),public.portal_notice_mark(uuid,uuid,uuid,text,uuid,boolean),public.portal_notice_settings(uuid,uuid,uuid,text,text,boolean,boolean,int),public.portal_notice_email_allowed(uuid,text) TO ${name}`);
      if ((await client.query("select to_regprocedure('public.portal_notice_feed(uuid,uuid,uuid,text,integer,integer,text[],boolean,date,date,text,text,text[],text)') is not null as installed")).rows[0]?.installed)
        await client.query(`GRANT EXECUTE ON FUNCTION public.portal_notice_feed(uuid,uuid,uuid,text,integer,integer,text[],boolean,date,date,text,text,text[],text),public.portal_notice_set_read(uuid,uuid,uuid,text,uuid,boolean) TO ${name}`);
    }
    if ((await client.query("select to_regprocedure('public.admin_registry_set(uuid,uuid,uuid,text,uuid,boolean,int,uuid,inet)') is not null as installed")).rows[0]?.installed) {
      await client.query(`REVOKE ALL ON public.admin_registry_state,public.admin_registry_change FROM ${name}`);
      await client.query(`GRANT SELECT (profile_id,archived,version) ON public.admin_registry_state TO ${name}`);
      await client.query(`GRANT EXECUTE ON FUNCTION public.admin_registry_set(uuid,uuid,uuid,text,uuid,boolean,int,uuid,inet) TO ${name}`);
    }
    if ((await client.query("select to_regclass('public.portal_runtime_settings') is not null as present")).rows[0]?.present) {
      await client.query(`REVOKE ALL ON public.portal_runtime_settings FROM ${name}`);
      await client.query(`GRANT SELECT(singleton,version,max_file_mb,formats,idle_minutes) ON public.portal_runtime_settings TO ${name}`);
      await client.query(`GRANT EXECUTE ON FUNCTION public.portal_runtime_settings_set(uuid,uuid,uuid,text,int,int,text[],int,inet) TO ${name}`);
    }
    const help = await client.query("SELECT to_regclass('public.help_articles') IS NOT NULL AS present");
    if (help.rows[0]?.present) {
      await client.query(`REVOKE DELETE, TRUNCATE ON help_articles, portal_help_contact FROM ${name}`);
      await client.query(`REVOKE TRUNCATE ON help_article_roles FROM ${name}`);
    }
    if ((await client.query("select to_regclass('public.audit_event_actor_context') is not null as installed")).rows[0]?.installed) {
      await client.query(`REVOKE ALL ON public.audit_event_actor_context FROM ${name}`);
      await client.query(`GRANT SELECT ON public.audit_event_actor_context TO ${name}`);
    }
    if ((await client.query("select to_regclass('public.adata_bulk_receipt') is not null as installed")).rows[0]?.installed) {
      await client.query(`REVOKE ALL ON public.adata_bulk_receipt,public.adata_bulk_priority FROM ${name}`);
      await client.query(`GRANT SELECT, INSERT ON public.adata_bulk_receipt,public.adata_bulk_priority TO ${name}`);
    }
    // Журнал аудита (AUD-02) и принятия NDA (FC-02, DBML: append-only) — только добавление:
    // у роли приложения нет UPDATE/DELETE.
    await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON audit_entries FROM ${name}`);
    await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON nda_acceptance FROM ${name}`);
    const consent = await client.query<{ exists: boolean }>(
      "SELECT to_regclass('account_nda_acceptance') IS NOT NULL AS exists",
    );
    if (consent.rows[0]?.exists) {
      await client.query(
        `REVOKE UPDATE, DELETE, TRUNCATE ON account_nda_acceptance, nda_acceptance_bridge FROM ${name}`,
      );
      await client.query(`REVOKE INSERT, UPDATE, DELETE ON nda_evidence_migration_report FROM ${name}`);
    }
    // Also usable during compatibility checks against the pre-history expand boundary.
    const history = await client.query<{ exists: boolean }>(
      "SELECT to_regclass('profile_file_history') IS NOT NULL AS exists",
    );
    if (history.rows[0]?.exists)
      await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON profile_file_history FROM ${name}`);
    // Canonical review expand is absent at older migration boundaries. Immutable maps and decisions
    // are append-only; assignments can be assigned/closed, while the current candidate cursor is mutable.
    const review = await client.query<{ exists: boolean }>(
      "SELECT to_regclass('review_assignment') IS NOT NULL AS exists",
    );
    if (review.rows[0]?.exists) {
      await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON review_decision, review_assignment_section FROM ${name}`);
      await client.query(`REVOKE DELETE, TRUNCATE ON review_assignment FROM ${name}`);
      for (const sequence of ['profile_review_assignment_order_seq', 'profile_review_decision_order_seq']) {
        const present = await client.query<{ exists: boolean }>('SELECT to_regclass($1) IS NOT NULL AS exists', [
          sequence,
        ]);
        if (present.rows[0]?.exists)
          await client.query(`GRANT USAGE ON SEQUENCE ${pg.escapeIdentifier(sequence)} TO ${name}`);
      }
    }
    // Журнал писем (NOT-18) — только добавление: запись и отправка идут одной транзакцией, сбой SMTP — откат.
    await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON notification FROM ${name}`);
    // Правила писем и справочники — данные релиза (миграция 0010): приложение их только читает.
    // Значения справочников (dictionary_entry) ведёт администратор — на них права обычные.
    await client.query(`REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON notification_rule, dictionary FROM ${name}`);
    await applyImbcRecordsGrants(client, role);
    await applyFileCutoverGrants(client, role);
    await applyAgarCdpGrants(client, role);
    await applyOperatorNotesGrants(client, role);
    await applyOperatorVisitsGrants(client, role);
    await applyOperatorCooperationGrants(client, role);
    await applyFreshnessGrants(client,role);
    await applyCatalogGrants(client, role);
    await applyExportSubscriptionGrants(client, role);
    await applyNdaPublicationGrants(client, role);
    await applyInitialImportGrants(client, role);
    if ((await client.query("select to_regclass('public.portal_inquiry_notice') is not null installed")).rows[0]?.installed) {
      await client.query(`REVOKE ALL ON portal_inquiry_notice FROM ${name}`);
      await client.query(`GRANT EXECUTE ON FUNCTION portal_inquiry_notice_context(uuid), portal_inquiry_notice_job(uuid,uuid,uuid), portal_inquiry_badge(uuid,uuid) TO ${name}`);
    }
    if ((await client.query("select to_regclass('public.sme_task_event') is not null installed")).rows[0]?.installed) {
      await client.query(`REVOKE UPDATE,DELETE,TRUNCATE ON public.sme_task_event FROM ${name}`);
      await client.query(`GRANT EXECUTE ON FUNCTION public.sme_task_agar_sources(uuid,uuid) TO ${name}`);
      await client.query(`GRANT USAGE ON SEQUENCE public.sme_task_event_revision_seq TO ${name}`);
    }
    await applyOperatorRequestsGrants(client,role);
    await applyAgarCdpTier3Grants(client, role);
    await applyAgarRequestGrants(client, role);
    await applyMigrationInvitesGrants(client, role);
    // Release 2 staging has no runtime readers/writers until NDA and approved publication are implemented.
    const forecast = await client.query<{ exists: boolean }>("SELECT to_regclass('forecast_version') IS NOT NULL AS exists");
    if (forecast.rows[0]?.exists)
      await client.query(`REVOKE ALL ON forecast_version, forecast_import_issue, forecast_line, forecast_classification FROM ${name}`);
    await applyForecastIntakeGrants(client, role);
    await applyTechnicalRequirementsGrants(client, role);
    if ((await client.query("SELECT to_regclass('public.portal_diligence_report') IS NOT NULL present")).rows[0]?.present) {
      await client.query(`REVOKE UPDATE,DELETE,TRUNCATE ON portal_diligence_report,portal_diligence_command,portal_diligence_task FROM ${name}`);
      await client.query(`GRANT UPDATE(report_id,resolved_by,completed_at) ON portal_diligence_task TO ${name}`);
    }
    if ((await client.query("SELECT to_regclass('public.portal_news_item') IS NOT NULL present")).rows[0]?.present) {
      await client.query(`REVOKE ALL ON portal_news_catalog_cursor FROM ${name}`);
      await client.query(`REVOKE UPDATE,DELETE,TRUNCATE ON portal_news_command FROM ${name}`);
      await client.query(`REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON portal_news_item FROM ${name}`);
      await client.query(`GRANT INSERT(category,profile_id,target_section,title_i18n,body_i18n,state,published_by,published_at),UPDATE(category,profile_id,target_section,title_i18n,body_i18n,state,published_by,published_at,version,updated_at,archived_at) ON portal_news_item TO ${name}`);
    }
    // MIG-09/10: test-publish-imported (0115). The marker is history: rows are kept, revert only stamps them.
    if ((await client.query("SELECT to_regclass('public.test_publication') IS NOT NULL present")).rows[0]?.present) {
      await client.query(`REVOKE DELETE,TRUNCATE ON test_publication FROM ${name}`);
      await client.query(`GRANT EXECUTE ON FUNCTION test_publication_seed_news_cursor(uuid),test_publication_drop_news_cursor(uuid) TO ${name}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    // Соединение, на котором не прошёл и ROLLBACK, в пул не возвращается.
    await client.query('ROLLBACK').catch((rollbackError: unknown) => {
      broken = rollbackError instanceof Error ? rollbackError : new Error('ROLLBACK failed');
    });
    throw error;
  } finally {
    client.release(broken);
  }
}
