import { ADATA_ATTEMPT_AUDIT_OBJECT } from '../adata/attempt-status.js';
import type { AdminAuditKind, DirectorAuditEvent, DirectorAuditDetail } from '@imbc/contracts';
import { sql } from 'drizzle-orm';

/** Public event dictionary. The ledger may also contain technical/imported records: preserve the row but never display arbitrary strings as labels or identifiers. */
const actionsByCategory: Record<DirectorAuditEvent['category'], string[]> = {
  access: group({
    auth: 'credentials_changed gate_denied locked_out otp_verified responsibility_accepted sign_in sign_out',
    nda: 'accepted linked published',
    registration: 'created',
  }),
  profiles: group({
    profile:
      'created edit file.uploaded freshness.accepted_change freshness.certificate freshness.confirmed freshness.grace_elapsed freshness.notice_sent read section.save source.e_ondiris.ambiguous source.e_ondiris.materialized source.initial source.main.materialized submit unlock update.confirmation verify',
    review: 'assign decide open submit_result take',
    tier: 'edit read read_products request',
    imbc_records: 'read edit',
    imbc_engagement: 'created updated',
    imbc_note: 'created updated',
    imbc_product_context: 'created updated',
    works_with: 'decided read_who requested validate',
    focal_point: 'read',
    certificate: 'schedule.changed',
  }),
  inquiries: group({
    inquiry: 'attachment_uploaded created message_added read read_all read_marked write',
    imbc_request: 'answer answered closed read send sent',
    operator_request: 'read replied reply send sent',
  }),
  localization: group({ lps: 'dashboard edit read read_open_projects' }),
  documents: group({
    file: 'downloaded orphan_purged read',
    technical_requirements: 'file_added file_removed file_replaced product_created product_renamed product_retired',
    org_chart_sample: 'current_changed uploaded',
  }),
  exports: group({
    catalog: 'export',
    subscriptions: 'manage',
    export_subscription: 'created updated deleted paused resumed',
    subscription: 'created updated deleted',
    audit: 'export',
  }),
  integration: group({
    adata: 'read_completed read_requested',
    external_checks: 'run read',
    e_ondiris: 'scope.accepted',
    migration: 'access applied imbc_acceptance invite pdf_attached pdf_map_staged resolved sme_seal staged',
    pull_api: 'issued manage revoked use',
  }),
  administration: group({
    account: 'became_inactive blocked email_changed invitation_resent invited reactivated role_changed unblocked',
    accounts: 'manage',
    organization: 'created mailbox_changed major_operator_changed',
    audit: 'read',
    activity: 'snapshot.created',
    dictionary: 'entry_created entry_deleted entry_mandatory_changed entry_restored entry_retired entry_updated',
    reference: 'loaded manage read',
    news: 'read manage created updated published unpublished withdrawn hidden deleted',
    help: 'contact_updated created deleted manage read updated published hidden',
    portal: 'settings_changed',
  }),
  forecast: group({ forecast: 'manage preparation.approved published read row_resolved row_withheld staged' }),
  diligence: group({
    diligence: 'report_published request_completed requested',
    due_diligence:
      'enhanced file_uploaded legacy_import legacy_retained override received run_requested source_replayed',
    portal_diligence: 'read_summary',
  }),
  surveys: group({
    site_survey: 'created file_uploaded legacy_import requested updated',
    operator_visit: 'created decided file_uploaded',
  }),
  catalog: [
    'company_page_opened',
    ...group({
      catalog: 'search',
      dashboard: 'read director_summary',
      agar: 'program_roster.imported read_published_statistics',
      agar_cdp: 'applicability_approved applicability_revoked created file_uploaded migrated requested updated',
      operator_marks: 'write',
      operator_note: 'created deleted',
      operator_notes: 'read write',
      operator_work: 'created updated deleted file_uploaded',
      manufacturer: 'archived restored',
    }),
  ],
  other: [],
};
function group(def: Record<string, string>) {
  return Object.entries(def).flatMap(([p, codes]) => codes.split(' ').map((c) => p + '.' + c));
}
const objects = [ADATA_ATTEMPT_AUDIT_OBJECT,
  ...'account account_nda_acceptance activity_snapshot agar_cdp agar_request api_access catalog dictionary dictionary_entry diligence_report diligence_source_snapshot diligence_task export_file export_subscription file_object file_version forecast_version help_article help_contact imbc_request initial_migration inquiry inquiry_attachment lps_company lps_entry lps_contact lps_location manufacturer_profile migration_invitation_batch nda_acceptance nda_version news operator_request operator_relation_entry operator_relation_file operator_visit org_chart_sample organization portal_settings profile_section review_assignment review_decision route site_survey tech_spec_file'.split(
    ' ',
  )];
const map = Object.fromEntries(
  Object.entries(actionsByCategory).flatMap(([c, codes]) => codes.map((code) => [code, c])),
);
/** AUD-03 (delta v1.4): the design's «Тип события» for each public event code. Unknown codes are moderation, as in js/roles/admin.js. */
const kindByCategory: Record<DirectorAuditEvent['category'], AdminAuditKind> = {
  access: 'session',
  profiles: 'moderation',
  inquiries: 'requests',
  localization: 'moderation',
  documents: 'content',
  exports: 'exports',
  integration: 'organizations',
  administration: 'content',
  forecast: 'content',
  diligence: 'dd',
  surveys: 'moderation',
  catalog: 'moderation',
  other: 'moderation',
};
const kindByPrefix: [string, AdminAuditKind][] = [
  ['nda.published', 'content'],
  ['file.downloaded', 'exports'],
  ['file.read', 'exports'],
  ['subscriptions.', 'subscriptions'],
  ['subscription.', 'subscriptions'],
  ['export_subscription.', 'subscriptions'],
  ['adata.', 'dd'],
  ['external_checks.', 'dd'],
  ['account.', 'users'],
  ['accounts.', 'users'],
  ['organization.', 'organizations'],
  ['audit.read', 'session'],
];
export function adminKind(action: string): AdminAuditKind {
  const prefix = kindByPrefix.find(([p]) => action === p || (p.endsWith('.') && action.startsWith(p)));
  if (prefix) return prefix[1];
  const category = map[action] as DirectorAuditEvent['category'] | undefined;
  return kindByCategory[category ?? 'other'];
}
const kinds = Object.fromEntries(Object.keys(map).map((code) => [code, adminKind(code)]));
const publicRow = sql`select a.id,a.at,a.user_id,a.organization_id,c.actor_name,c.organization_name,c.actor_role::text as actor_role,
case when dict.value is not null then a.action else 'unclassified' end as action,coalesce(dict.value,'other') as category,
coalesce(${JSON.stringify(kinds)}::jsonb->>a.action,'moderation') as kind,host(a.ip) as ip,
case a.outcome when 'ok' then 'success' when 'success' then 'success' when 'denied' then 'denied' when 'failed' then 'failed' else 'other' end as result,
case when a.object_type=any(${sql.param(objects)}::text[]) then a.object_type else 'unknown' end as object_type,
case when a.object_type=any(${sql.param(objects)}::text[]) and length(a.object_id)=36 and a.object_id~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then lower(a.object_id) end as object_id
from audit_entries a left join audit_event_actor_context c on c.event_id=a.id left join jsonb_each_text(${JSON.stringify(map)}::jsonb) dict on dict.key=a.action`;
export { publicRow };
export interface PublicRow {
  id: string;
  at: Date;
  user_id: string | null;
  organization_id: string | null;
  actor_name: string | null;
  organization_name: string | null;
  actor_role: DirectorAuditEvent['actor']['role'];
  action: string;
  category: DirectorAuditEvent['category'];
  result: DirectorAuditEvent['result'];
  object_type: string;
  object_id: string | null;
  kind: AdminAuditKind;
  ip: string | null;
  object_name?: string | null;
  [key: string]: unknown;
}
/** The administrator's row adds the IP and the object's display name (AUD-03, delta v1.4); the director's stays as before. */
export function toEvent(r: PublicRow, admin = false): DirectorAuditEvent {
  const base = directorEvent(r);
  return admin
    ? { ...base, object: { ...base.object, name: r.object_name ?? null }, ip: r.ip && r.ip.length <= 45 ? r.ip : null }
    : base;
}
function directorEvent(r: PublicRow): DirectorAuditEvent {
  return {
    id: r.id,
    at: new Date(r.at).toISOString(),
    action: r.action,
    category: r.category,
    result: r.result,
    actor: {
      userId: r.user_id,
      organizationId: r.organization_id,
      name: r.actor_name,
      organizationName: r.organization_name,
      role: r.actor_role,
      identitySource: r.actor_role ? 'event' : 'identifiers',
    },
    object: { type: r.object_type, id: r.object_id },
    kind: r.kind,
  };
}
/** Display names for the objects the administrator manages; others stay unnamed. */
export const objectName = sql`case p.object_type
  when 'manufacturer_profile' then (select o.name from manufacturer_profile mp join organizations o on o.id=mp.organization_id where mp.id::text=p.object_id)
  when 'account' then (select coalesce(nullif(u.full_name,''),u.email) from user_accounts u where u.id::text=p.object_id)
  when 'organization' then (select o.name from organizations o where o.id::text=p.object_id)
  end`;
const secret = /secret|token|hash|password|passwd|otp|credential|cookie|session|api_?key|signature|salt/i;
const fieldName = /^[A-Za-z][A-Za-z0-9_.]{0,63}$/;
/** «До» / «После» (AUD-03): flat scalar values only; nested values are summarised and secrets never leave the ledger. */
export function auditValues(raw: unknown): Record<string, string | number | boolean | null> | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return { value: scalar(raw) };
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= 40) break;
    if (!fieldName.test(key) || secret.test(key)) continue;
    out[key] = scalar(value);
  }
  return out;
}
function scalar(value: unknown): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return value.length > 300 ? value.slice(0, 299) + '…' : value;
  const text = JSON.stringify(value);
  return text.length > 300 ? text.slice(0, 299) + '…' : text;
}
/** The stored diff has `before`/`after`, or is itself the recorded change. */
export function auditDiff(raw: unknown): { before: ReturnType<typeof auditValues>; after: ReturnType<typeof auditValues> } {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && ('before' in raw || 'after' in raw)) {
    const d = raw as { before?: unknown; after?: unknown };
    return { before: auditValues(d.before), after: auditValues(d.after) };
  }
  return { before: null, after: auditValues(raw) };
}
const states = new Set(
  'active inactive blocked invited pending draft working submitted under_review verified rejected published archived deleted open waiting replied closed approved superseded uploaded unverified green amber red under_assessment ceased'.split(
    ' ',
  ),
);
const levels = new Set(['low', 'medium', 'high']);
const allowed: Partial<Record<DirectorAuditEvent['category'], Readonly<Record<string, ReadonlySet<string>>>>> = {
  profiles: { status: states, state: states },
  access: { state: states },
  administration: { state: states, status: states },
  inquiries: { status: states, state: states },
  localization: { status: states, potential: levels, localization_potential: levels },
  diligence: { status: states, state: states },
};
const safePart = (o: unknown, k: string, values: ReadonlySet<string>): string | null | undefined => {
  if (o == null) return null;
  if (typeof o !== 'object' || Array.isArray(o)) return undefined;
  const v = (o as Record<string, unknown>)[k];
  if (v == null) return null;
  return typeof v === 'string' && values.has(v) ? v : undefined;
};
export function changes(category: DirectorAuditEvent['category'], diff: unknown): DirectorAuditDetail['changes'] {
  if (!diff || typeof diff !== 'object' || Array.isArray(diff)) return [];
  const d = diff as Record<string, unknown>;
  return Object.entries(allowed[category] ?? {}).flatMap(([field, values]) => {
    const before = safePart(d.before, field, values),
      after = safePart(d.after, field, values);
    return before !== undefined && after !== undefined && before !== after ? [{ field, before, after }] : [];
  });
}

// The legacy response contract permits a nullable diff. Keep previously authorised LPS
// profile links, but do not return a director's old endpoint as a raw technical audit dump.
export function legacyDirectorDiff(action: string, objectType: string, raw: unknown, canReadLink: boolean) {
  const before: Record<string, string | null> = {},
    after: Record<string, string | null> = {};
  const cat = map[action] as DirectorAuditEvent['category'] | undefined;
  for (const change of changes(cat ?? 'other', raw)) {
    before[change.field] = change.before;
    after[change.field] = change.after;
  }
  if (canReadLink && objectType === 'lps_entry' && raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const diff = raw as Record<string, unknown>;
    for (const [key, out] of [
      ['before', before],
      ['after', after],
    ] as const) {
      const src = diff[key];
      if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
      const ref = (src as Record<string, unknown>).manufacturerProfileId;
      if (ref === null || (typeof ref === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(ref)))
        out.manufacturerProfileId = ref;
    }
  }
  return Object.keys(before).length || Object.keys(after).length ? { before, after } : null;
}
