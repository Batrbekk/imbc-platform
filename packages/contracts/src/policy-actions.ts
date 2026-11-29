import type { Role } from './enums.js';

/** GEN-10: action names and data scopes used by release policy rows and the server evaluator. */
export const POLICY_ACTIONS = [
  'profile.read',
  'profile.edit',
  'profile.verify',
  'review.take',
  'review.assign',
  'imbc_records.read',
  'imbc_records.edit',
  'external_checks.run',
  'external_checks.read',
  'works_with.validate',
  'works_with.read_who',
  'accounts.manage',
  'reference.manage',
  'reference.read',
  'forecast.manage',
  'forecast.read',
  'migration.invite',
  'catalog.search',
  'dashboard.read',
  'dashboard.director_summary',
  'agar.read_published_statistics',
  'catalog.export',
  'subscriptions.manage',
  'pull_api.manage',
  'pull_api.use',
  'operator_marks.write',
  'operator_notes.read',
  'operator_notes.write',
  'imbc_request.send',
  'imbc_request.answer',
  'imbc_request.read',
  'operator_request.send',
  'operator_request.reply',
  'portal_diligence.read_summary',
  'news.read',
  'news.manage',
  'inquiry.read',
  'inquiry.write',
  'operator_request.read',
  'audit.read',
  'tier.read',
  'tier.read_products',
  'tier.request',
  'tier.edit',
  'focal_point.read',
  'lps.read',
  'lps.edit',
  'lps.dashboard',
] as const;
export type PolicyAction = (typeof POLICY_ACTIONS)[number];
export type PolicyScope = 'own' | 'visible' | 'all' | 'after_nda' | 'account_events';

/** Complete v1.4 taxonomy. The SQL/file enum gains G in the policy/LPS expand, after the NDA expand. */
export const POLICY_DATA_CLASSES = [
  'a_register',
  'b_manufacturer',
  'c_imbc',
  'd_operator',
  'e_administration',
  'f_forecast',
  'g_lps',
] as const;
export type PolicyDataClass = (typeof POLICY_DATA_CLASSES)[number];

/** Primary class for the legacy action-only guard; explicit class checks use the same rule dataset. */
export const POLICY_ACTION_CLASS: Readonly<Record<PolicyAction, PolicyDataClass>> = {
  'profile.read': 'b_manufacturer',
  'profile.edit': 'b_manufacturer',
  'profile.verify': 'b_manufacturer',
  'review.take': 'c_imbc',
  'review.assign': 'e_administration',
  'imbc_records.read': 'c_imbc',
  'imbc_records.edit': 'c_imbc',
  'external_checks.run': 'c_imbc',
  'external_checks.read': 'c_imbc',
  'works_with.validate': 'c_imbc',
  'works_with.read_who': 'c_imbc',
  'accounts.manage': 'e_administration',
  'reference.manage': 'e_administration',
  'reference.read': 'e_administration',
  'forecast.manage': 'f_forecast',
  'forecast.read': 'f_forecast',
  'migration.invite': 'e_administration',
  'catalog.search': 'a_register',
  'dashboard.read': 'a_register',
  'dashboard.director_summary': 'c_imbc',
  'agar.read_published_statistics': 'a_register',
  'catalog.export': 'a_register',
  'subscriptions.manage': 'd_operator',
  'pull_api.manage': 'e_administration',
  'pull_api.use': 'd_operator',
  'operator_marks.write': 'd_operator',
  'operator_notes.read': 'd_operator',
  'operator_notes.write': 'd_operator',
  'imbc_request.send': 'd_operator',
  'imbc_request.answer': 'c_imbc',
  'imbc_request.read': 'c_imbc',
  'operator_request.send': 'd_operator',
  'operator_request.reply': 'b_manufacturer',
  'portal_diligence.read_summary': 'a_register',
  'news.read': 'a_register',
  'news.manage': 'e_administration',
  'inquiry.read': 'c_imbc',
  'inquiry.write': 'c_imbc',
  'operator_request.read': 'c_imbc',
  'audit.read': 'e_administration',
  'tier.read': 'a_register',
  'tier.read_products': 'a_register',
  'tier.request': 'c_imbc',
  'tier.edit': 'c_imbc',
  'focal_point.read': 'b_manufacturer',
  'lps.read': 'g_lps',
  'lps.edit': 'g_lps',
  'lps.dashboard': 'g_lps',
};

// OPR-20 / GEN-08: one URL serves three distinct party projections. Legacy action defaults remain unchanged.
export function policyDefaultClass(role: Role, action: PolicyAction): PolicyDataClass {
  if (action === 'inquiry.read' || action === 'inquiry.write') {
    if (role === 'operator') return 'd_operator';
    if (role === 'manufacturer') return 'b_manufacturer';
  }
  return POLICY_ACTION_CLASS[action];
}
