import { DIRECTOR_INQUIRY_READ_RULE, isImbcAssessmentRule, PRE_ADMIN_PORTAL_POLICY_RULES, PRE_OBSERVER_PROJECTS_POLICY_RULES, PRE_DIRECTOR_OVERVIEW_POLICY_RULES, PRE_HELP_POLICY_RULES, PRE_PORTAL_DILIGENCE_POLICY_RULES, PRE_PORTAL_NEWS_POLICY_RULES, PRE_PORTAL_INQUIRY_POLICY_RULES, PRE_REQUESTS_POLICY_RULES, RELEASE_POLICY_RULES, policyRuleKey, policyRuleDefinitionSchema, validatePolicyRules } from '@imbc/contracts';
import type pg from 'pg';

/**
 * GEN-10: this release writes the single repository dataset after the DDL transaction commits.
 * PostgreSQL cannot use a newly added enum label before that commit. An empty/invalid table fails
 * API/worker startup; the migrator completes this atomic data step before reporting success.
 */
export async function applyReleasePolicyRules(client: pg.PoolClient): Promise<void> {
  const existence = await client.query<{ adminportal: boolean; expertpublisher: boolean; exists: boolean; requests: boolean; obsprojects:boolean; director: boolean; help: boolean; diligence: boolean; news: boolean; inquiries: boolean; adminsync: boolean; directorinquiry: boolean; assessment: boolean }>(
    "select to_regprocedure('public.portal_notice_audit_events()') is not null as adminportal, to_regprocedure('public.forecast_assert_sme_publisher(uuid,uuid)') is not null as expertpublisher, to_regclass('public.policy_rule') is not null as exists, to_regclass('public.lps_observer_open_project') is not null as obsprojects, to_regprocedure('public.portal_director_overview(uuid,uuid,uuid,text)') is not null as director, to_regclass('public.help_articles') is not null as help, to_regclass('public.request_operation') is not null as requests, to_regclass('public.portal_diligence_report') is not null as diligence, to_regclass('public.portal_news_item') is not null as news, to_regclass('public.portal_inquiry') is not null as inquiries, to_regclass('public.adata_quarterly_run') is not null as adminsync, to_regprocedure('public.portal_inquiry_read_only(uuid)') is not null as directorinquiry, to_regclass('public.imbc_assessment') is not null as assessment",
  );
  if (!existence.rows[0]?.exists) return;
  const byStage = validatePolicyRules(existence.rows[0].adminportal ? RELEASE_POLICY_RULES : existence.rows[0].obsprojects ? PRE_ADMIN_PORTAL_POLICY_RULES : existence.rows[0].help ? PRE_OBSERVER_PROJECTS_POLICY_RULES : existence.rows[0].director ? PRE_HELP_POLICY_RULES : existence.rows[0].diligence ? PRE_DIRECTOR_OVERVIEW_POLICY_RULES : existence.rows[0].news ? PRE_PORTAL_DILIGENCE_POLICY_RULES : existence.rows[0].inquiries ? PRE_PORTAL_NEWS_POLICY_RULES : existence.rows[0].requests ? PRE_PORTAL_INQUIRY_POLICY_RULES : PRE_REQUESTS_POLICY_RULES);
  const published = existence.rows[0].expertpublisher ? byStage : byStage.filter(r => r.action !== 'forecast.publish');
  // Owner decision 30.11.2026: the administrator's company sync needs the `admin_sync` attempt trigger of 0107.
  const synced = existence.rows[0].adminsync ? published : published.filter(r => r.action !== 'external_sync.run');
  // IMBC-18 / NOT-32: the director's read-only inquiry row needed the SQL functions of 0110. P1-02 (owner's decision
  // 05.12.2026): the release no longer carries the row, so this filter keeps nothing back; the row is deleted below.
  const inquiry = existence.rows[0].directorinquiry ? synced : synced.filter(r => policyRuleKey(r) !== policyRuleKey(DIRECTOR_INQUIRY_READ_RULE));
  // «Оценка IMBC» (B12 от 03.12.2026): права на оценку — вместе с её таблицей и видом 0122.
  const release = existence.rows[0].assessment ? inquiry : inquiry.filter(r => !isImbcAssessmentRule(r));
  await client.query('BEGIN');
  try {
    await client.query('LOCK TABLE policy_rule IN SHARE ROW EXCLUSIVE MODE');
    const current = await client.query(
      'select role, data_class as "dataClass", action, condition, effect from policy_rule',
    );
    const expected = new Map(release.map((row) => [policyRuleKey(row), row.effect]));
    const same =
      current.rows.length === release.length &&
      current.rows.every((row: unknown) => {
        const parsed = policyRuleDefinitionSchema.safeParse(row);
        return parsed.success && expected.get(policyRuleKey(parsed.data)) === parsed.data.effect;
      });
    if (!same) {
      // Retain stable IDs for existing release keys; only obsolete keys are removed.
      await client.query(
        `delete from policy_rule p where not exists (
          select 1 from jsonb_to_recordset($1::jsonb) as r(role text, "dataClass" text, action text, condition text)
          where p.role::text=r.role and p.data_class::text=r."dataClass" and p.action=r.action and p.condition=r.condition
        )`,
        [JSON.stringify(release)],
      );
      for (const row of release)
        await client.query(`insert into policy_rule(role,data_class,action,condition,effect) values($1,$2,$3,$4,$5)
          on conflict(role,data_class,action,condition) do update set effect=excluded.effect
          where policy_rule.effect is distinct from excluded.effect`, [
          row.role,
          row.dataClass,
          row.action,
          row.condition,
          row.effect,
        ]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
