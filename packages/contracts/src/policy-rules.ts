import { z } from 'zod';
import { ROLES, type Role } from './enums.js';
import {
  POLICY_ACTIONS,
  POLICY_ACTION_CLASS,
  POLICY_DATA_CLASSES,
  policyDefaultClass,
  type PolicyAction,
  type PolicyDataClass,
  type PolicyScope,
} from './policy-actions.js';

/** account_events stays in the SQL check constraint (expand/contract, NFR-06); the release no longer grants it. Condition is DBML text. */
export const POLICY_CONDITIONS = [
  'own_organisation',
  'visible_profile',
  'owner',
  'nda_accepted',
  'account_events',
  'none',
] as const;
export type PolicyCondition = (typeof POLICY_CONDITIONS)[number];
export const policyRuleDefinitionSchema = z.strictObject({
  role: z.enum(ROLES),
  dataClass: z.enum(POLICY_DATA_CLASSES),
  action: z.enum(POLICY_ACTIONS),
  condition: z.enum(POLICY_CONDITIONS),
  effect: z.enum(['allow', 'deny']),
});
export type PolicyRuleDefinition = z.infer<typeof policyRuleDefinitionSchema>;

const allow = (role: Role, condition: PolicyCondition, actions: readonly PolicyAction[]): PolicyRuleDefinition[] =>
  actions.map((action) => ({ role, action, dataClass: POLICY_ACTION_CLASS[action], condition, effect: 'allow' }));

const manufacturerRequestRead = Object.freeze({
  role: 'manufacturer', action: 'operator_request.read', dataClass: 'b_manufacturer',
  condition: 'own_organisation', effect: 'allow',
} satisfies PolicyRuleDefinition);
const operatorRequestReads = [
  { role: 'operator', action: 'imbc_request.read', dataClass: 'd_operator', condition: 'owner', effect: 'allow' },
  { role: 'operator', action: 'operator_request.read', dataClass: 'd_operator', condition: 'owner', effect: 'allow' },
] as const satisfies readonly PolicyRuleDefinition[];
const requestsStageRules = new Set<PolicyRuleDefinition>([manufacturerRequestRead, ...operatorRequestReads]);
// OPR-20 / OPR-21 / GEN-08: operator and manufacturer see only their party. SME can join any thread.
// Existing exact-owner R2 requests retain their own grants and record-level visibility.
const portalInquiryRules = (['operator','manufacturer','expert'] as const).flatMap(role =>
  (['inquiry.read','inquiry.write'] as const).map(action => ({
    role, action, dataClass: policyDefaultClass(role,action), condition: role === 'expert' ? 'none' : 'own_organisation', effect: 'allow',
  } satisfies PolicyRuleDefinition)));
// IMBC-18 / NOT-32: from 01.12.2026 the IMBC General Director read every inquiry as the SME (SQL migration 0110).
// P1-02, owner's decision 05.12.2026 (designer's wave 2): the director has no requests register and no correspondence,
// only the overview numbers and the audit. The row is no longer released; the migrator deletes it (NFR-06: deleting a
// `policy_rule` row is safe for the previous application, which then refuses the director as well).
export const DIRECTOR_INQUIRY_READ_RULE = Object.freeze({
  role: 'director', action: 'inquiry.read', dataClass: 'c_imbc', condition: 'none', effect: 'allow',
} satisfies PolicyRuleDefinition);
/**
 * Owner's decision 05.12.2026 (designer's wave 2), withdrawn from the release and kept in the historical stage sets below:
 * - P1-02: the director reads neither the earlier requests register nor its replies (`imbc_request.read`,
 *   `operator_request.read`); the overview keeps the counts (`dashboard.director_summary`);
 * - P1-05 (instead of OPR-22 «visible to SME and director», 30.11.2026): operator notes and visits are visible to the
 *   operator's own organisation only — neither the SME nor the director reads them (`operator_notes.read`).
 */
export const WAVE2_RETIRED_STAFF_RULES: readonly PolicyRuleDefinition[] = Object.freeze([
  ...allow('expert', 'none', ['operator_notes.read']),
  ...allow('director', 'none', ['operator_notes.read', 'imbc_request.read', 'operator_request.read']),
].map((rule) => Object.freeze(rule)));

/**
 * «Оценка IMBC» (просьба IMBC 03.12.2026, B12; решение команды 05.12.2026) — одно место прав:
 * - `imbc_assessment.write` — только Специалист IMBC; сервер ещё требует его собственную запись обследования;
 * - `imbc_assessment.read` — отдельный процент компании: SME, ГД и Администратор IMBC;
 * - `imbc_assessment.filter` — отбор «Обзора» и каталога по диапазону (раскрывает, у кого какая оценка): те же роли.
 * Оператор, наблюдатель и производитель процента не видят и диапазоном не отбирают — консервативно по умолчанию; открыть
 * им — добавить роль сюда. Число заводов в диапазонах видят все роли с «Обзором» (`dashboard.read`).
 */
export const IMBC_ASSESSMENT_POLICY_RULES: readonly PolicyRuleDefinition[] = Object.freeze([
  ...allow('expert', 'none', ['imbc_assessment.write']),
  ...(['expert', 'director', 'administrator'] as const).flatMap((role) =>
    allow(role, 'none', ['imbc_assessment.read', 'imbc_assessment.filter'])),
].map((rule) => Object.freeze(rule)));
export const isImbcAssessmentRule = (rule: PolicyRuleDefinition) => rule.action.startsWith('imbc_assessment.');

/**
 * GEN-04 / LPS-03 (v1.3): the director edited the LPS register. Removed from the release by P1-01 (owner decision
 * 05.12.2026): the director only reads projects. Earlier stages keep the row, so a historical replay stays exact.
 */
export const DIRECTOR_LPS_EDIT_RULE = Object.freeze({
  role: 'director', action: 'lps.edit', dataClass: 'g_lps', condition: 'none', effect: 'allow',
} satisfies PolicyRuleDefinition);

/** GEN-10 / v1.4 section 4: one release dataset, including G. Absence of a row always denies. */
export const RELEASE_POLICY_RULES: readonly PolicyRuleDefinition[] = Object.freeze(
  [
    ...portalInquiryRules,
    ...IMBC_ASSESSMENT_POLICY_RULES,
    ...allow('expert', 'none', ['forecast.publish']),
    ...allow('observer','none',['lps.read_open_projects']),
    ...allow('director','none',['dashboard.director_summary']),
    ...allow('observer','visible_profile',['agar.read_published_statistics']),
    ...(['operator','observer','expert','director','administrator'] as const).flatMap(role=>allow(role,'none',['portal_diligence.read_summary'])),
    ...allow('operator','none',['news.read']), ...allow('observer','none',['news.read']), ...allow('director','none',['news.read']),
    ...allow('administrator','none',['news.manage']),
    ...ROLES.flatMap(role=>allow(role,'none',['help.read'])),
    ...allow('administrator','none',['help.manage']),
    ...allow('manufacturer', 'own_organisation', [
      'profile.read',
      'profile.edit',
      'operator_request.reply',
      'tier.read',
      'tier.read_products',
      'tier.request',
      'focal_point.read',
    ]),
    manufacturerRequestRead,
    ...allow('manufacturer', 'nda_accepted', ['forecast.read']),
    ...allow('expert', 'none', [
      'profile.read',
      'profile.verify',
      'review.take',
      'imbc_records.read',
      'imbc_records.edit',
      'external_checks.run',
      'external_checks.read',
      'works_with.validate',
      'works_with.read_who',
      'catalog.search',
      'catalog.export',
      'imbc_request.answer',
      'imbc_request.read',
      'operator_request.read',
      'forecast.read',
      'tier.read',
      'tier.read_products',
      'tier.edit',
      'focal_point.read',
      'lps.read',
      'lps.edit',
      'lps.dashboard',
    ]),
    ...allow('administrator', 'none', [
      'review.assign',
      'accounts.manage',
      'reference.manage',
      'reference.read',
      'forecast.manage',
      'forecast.read',
      'migration.invite',
      'pull_api.manage',
      'lps.read',
      'lps.edit',
      'lps.dashboard',
      // Owner decision 30.11.2026 (delta v1.4, instead of ADM-06): the administrator reads the full catalogue,
      // the company profile with the due diligence report and the overview analytics, as in the approved design.
      'catalog.search',
      'dashboard.read',
      'profile.read',
      'external_checks.read',
      'tier.read',
      'tier.read_products',
      'focal_point.read',
    ]),
    // AUD-03 (delta v1.4): the administrator reads the full journal, not only account and LPS events.
    ...allow('administrator', 'none', ['audit.read']),
    // Owner decision 30.11.2026 (delta v1.4): the administrator starts the Adata and e-Ondiris sync of one company.
    ...allow('administrator', 'none', ['external_sync.run']),
    ...allow('director', 'none', [
      'profile.read',
      'imbc_records.read',
      'external_checks.read',
      'works_with.read_who',
      'reference.read',
      'forecast.read',
      'catalog.search',
      'dashboard.read',
      'catalog.export',
      'audit.read',
      'tier.read',
      'tier.read_products',
      'focal_point.read',
      // P1-01 (owner decision 05.12.2026, wave 2 of the designer): the director reads the extended LPS projection but
      // no longer creates, changes or deletes projects — no `lps.edit` row (DIRECTOR_LPS_EDIT_RULE stays in history).
      'lps.read',
      'lps.dashboard',
    ]),
    ...allow('operator', 'visible_profile', [
      'catalog.search',
      'dashboard.read',
      'catalog.export',
      'operator_request.send',
      'tier.read',
      'tier.read_products',
      'focal_point.read',
    ]),
    ...allow('operator', 'owner', [
      'subscriptions.manage',
      'pull_api.use',
      'operator_marks.write',
      'operator_notes.read',
      'operator_notes.write',
      'imbc_request.send',
    ]),
    ...operatorRequestReads,
    ...allow('operator', 'none', ['lps.read', 'lps.dashboard']),
    ...allow('observer', 'visible_profile', ['catalog.search', 'dashboard.read', 'tier.read']),
  ].map((rule) => Object.freeze(rule)),
);

/** Versions before the redesigned administrative portal kept the administrator out of the
 * catalogue and limited audit reads to account events. Keep a real historical data set:
 * a bounded migration/recovery must never introduce privileges from the latest UI. */
const redesignedAdminReads: ReadonlySet<string> = new Set([
  'catalog.search','dashboard.read','profile.read','external_checks.read','tier.read','tier.read_products','focal_point.read',
]);
export const PRE_ADMIN_PORTAL_POLICY_RULES: readonly PolicyRuleDefinition[] = Object.freeze([
  ...[...RELEASE_POLICY_RULES, ...WAVE2_RETIRED_STAFF_RULES].filter(rule => rule.action !== 'forecast.publish' && rule.action !== 'external_sync.run' && rule !== DIRECTOR_INQUIRY_READ_RULE && !isImbcAssessmentRule(rule) &&
    !(rule.role === 'administrator' && redesignedAdminReads.has(rule.action)))
    .map(rule => rule.role === 'administrator' && rule.action === 'audit.read'
      ? Object.freeze({ ...rule, condition: 'account_events' as const }) : rule),
  DIRECTOR_LPS_EDIT_RULE,
]);
export const PRE_OBSERVER_PROJECTS_POLICY_RULES = Object.freeze(
  PRE_ADMIN_PORTAL_POLICY_RULES.filter(rule => rule.action !== 'lps.read_open_projects'),
);
export const PRE_HELP_POLICY_RULES = Object.freeze(PRE_OBSERVER_PROJECTS_POLICY_RULES.filter(rule=>rule.action!=='help.read'&&rule.action!=='help.manage'));
export const PRE_DIRECTOR_OVERVIEW_POLICY_RULES = Object.freeze(PRE_HELP_POLICY_RULES.filter(rule=>rule.action!=='dashboard.director_summary'&&rule.action!=='agar.read_published_statistics'));
export const PRE_PORTAL_DILIGENCE_POLICY_RULES = Object.freeze(PRE_DIRECTOR_OVERVIEW_POLICY_RULES.filter(rule=>rule.action!=='portal_diligence.read_summary'));
export const PRE_PORTAL_NEWS_POLICY_RULES = Object.freeze(PRE_PORTAL_DILIGENCE_POLICY_RULES.filter(rule=>rule.action!=='news.read'&&rule.action!=='news.manage'));
export const PRE_PORTAL_INQUIRY_POLICY_RULES = Object.freeze(PRE_PORTAL_NEWS_POLICY_RULES.filter(rule => rule.action !== 'inquiry.read' && rule.action !== 'inquiry.write'));
export const PRE_REQUESTS_POLICY_RULES = Object.freeze(PRE_PORTAL_INQUIRY_POLICY_RULES.filter((rule) => !requestsStageRules.has(rule)));

const scope: Record<PolicyCondition, PolicyScope> = {
  own_organisation: 'own',
  owner: 'own',
  visible_profile: 'visible',
  nda_accepted: 'after_nda',
  account_events: 'account_events',
  none: 'all',
};
export type CompiledPolicyMatrix = Record<Role, Partial<Record<PolicyAction, PolicyScope>>>;
export function policyRuleKey(rule: PolicyRuleDefinition): string {
  return [rule.role, rule.dataClass, rule.action, rule.condition].join(':');
}

/** Reject unknown or ambiguous release rows rather than selecting a wider scope by iteration order. */
export function validatePolicyRules(input: readonly unknown[]): PolicyRuleDefinition[] {
  const rules = input.map((rule) => policyRuleDefinitionSchema.parse(rule));
  const seen = new Set<string>();
  const allowScopes = new Map<string, Set<PolicyScope>>();
  for (const rule of rules) {
    const key = policyRuleKey(rule);
    if (seen.has(key)) throw new Error('duplicate_policy_rule');
    seen.add(key);
    if (rule.effect === 'allow') {
      const group = [rule.role, rule.action, rule.dataClass].join(':');
      const scopes = allowScopes.get(group) ?? new Set<PolicyScope>();
      scopes.add(scope[rule.condition]);
      if (scopes.size > 1) throw new Error('ambiguous_policy_scope');
      allowScopes.set(group, scopes);
    }
  }
  return rules;
}

/** Before a record is loaded, a matching explicit deny conservatively blocks that action/class. */
export function policyScopeFor(
  rules: readonly PolicyRuleDefinition[],
  role: Role,
  action: PolicyAction,
  dataClass: PolicyDataClass = policyDefaultClass(role,action),
): PolicyScope | null {
  const matches = rules.filter((rule) => rule.role === role && rule.action === action && rule.dataClass === dataClass);
  if (matches.some((rule) => rule.effect === 'deny')) return null;
  const allowed = matches.find((rule) => rule.effect === 'allow');
  return allowed ? scope[allowed.condition] : null;
}

export function compilePolicyMatrix(input: readonly unknown[]): CompiledPolicyMatrix {
  const rules = validatePolicyRules(input);
  const matrix = Object.fromEntries(ROLES.map((role) => [role, {}])) as CompiledPolicyMatrix;
  for (const role of ROLES)
    for (const action of POLICY_ACTIONS) {
      const permission = policyScopeFor(rules, role, action);
      if (permission !== null) matrix[role][action] = permission;
    }
  return matrix;
}
