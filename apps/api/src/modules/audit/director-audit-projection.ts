import { ADATA_ATTEMPT_AUDIT_OBJECT } from '../adata/attempt-status.js';
import { AGAR_CDP_STATUSES, PORTAL_NEWS_CATEGORIES, ACCOUNT_STATES, ORGANIZATION_TYPES, PROFILE_TIERS, ROLES } from '@imbc/contracts';
const SUBSCRIPTION_STATES = ['active', 'paused', 'deleted'] as const,
  SUBSCRIPTION_FORMATS = ['csv', 'xlsx'] as const,
  SUBSCRIPTION_PERIODS = ['daily', 'weekly', 'monthly'] as const;
import type { AdminAuditKind, DirectorAuditEvent, DirectorAuditDetail } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { z } from 'zod';

/** Public event dictionary. The ledger may also contain technical/imported records: preserve the row but never display arbitrary strings as labels or identifiers. */
const actionsByCategory: Record<DirectorAuditEvent['category'], string[]> = {
  access: group({
    // P1-08 (AUD-03): a policy refusal of a page or API call is one access event, not an operation of its action.
    access: 'denied',
    auth: 'credentials_changed gate_denied locked_out otp_verified responsibility_accepted sign_in sign_out',
    nda: 'accepted linked published',
    registration: 'created',
  }),
  profiles: group({
    profile:
      'created edit file.uploaded freshness.accepted_change freshness.certificate freshness.confirmed freshness.grace_elapsed freshness.notice_sent read section.save source.e_ondiris.ambiguous source.e_ondiris.materialized source.initial source.main.materialized submit test_published test_unpublished unlock update.confirmation verify',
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
    inquiry: 'attachment_discarded attachment_uploaded created message_added read read_all read_marked write',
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
    // P1-08 (AUD-03): `subscriptions.manage` rows are shown as the operation they record (see `subscriptionCode`).
    export_subscription: 'created updated deleted paused resumed run',
    subscription: 'created updated deleted',
    audit: 'export',
  }),
  integration: group({
    // MIG-09/10: one load event of the analyst's Adata snapshot of 27.11.2026.
    adata: 'read_completed read_requested snapshot_loaded',
    external_checks: 'run read',
    // Owner decision 30.11.2026: the administrator's Adata and e-Ondiris sync of one company.
    // Owner decision 06.12.2026: the administrator's Adata run over all companies (one event, numbers only).
    external_sync: 'bulk_requested requested run',
    e_ondiris: 'scope.accepted',
    // MIG-09/10, owner's decision 01.12.2026: one event per run of test-publish-imported and of import-enrich
    // (including its retype, lps-regions and agar-roster subcommands, designer's audit 02.12.2026, SME comment 03.12.2026).
    migration: 'access agar_roster_imported applied imbc_acceptance imbc_assessment_imported import_enriched import_retyped invite lps_regions_filled pdf_attached pdf_map_staged resolved sme_seal staged test_publication_applied test_publication_reverted',
    pull_api: 'issued manage revoked use',
  }),
  administration: group({
    account: 'became_inactive blocked email_changed invitation_resent invited password_reset_sent reactivated role_changed unblocked',
    accounts: 'manage',
    // B-14 (ADM-13): an organisation's edit and deletion are classified events, not «Неклассифицированное действие».
    organization: 'created deleted mailbox_changed major_operator_changed updated',
    audit: 'read',
    activity: 'snapshot.created',
    dictionary: 'entry_created entry_deleted entry_mandatory_changed entry_restored entry_retired entry_updated',
    reference: 'loaded manage read',
    news: 'read manage create edit visibility remove created updated published unpublished withdrawn hidden deleted digest_changed',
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
    // «Оценка IMBC» (B12 от 03.12.2026): оценка SME при записи обследования и отказ в чтении процента.
    imbc_assessment: 'recorded read write filter',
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
      operator_work: 'created updated deleted file_uploaded migrated',
      manufacturer: 'archived restored',
    }),
  ],
  other: [],
};
function group(def: Record<string, string>) {
  return Object.entries(def).flatMap(([p, codes]) => codes.split(' ').map((c) => p + '.' + c));
}
const objects = [ADATA_ATTEMPT_AUDIT_OBJECT, 'adata_bulk_sync',
  ...'subscription_run account account_nda_acceptance activity_snapshot adata_snapshot agar_cdp agar_request api_access catalog dictionary dictionary_entry diligence_report diligence_source_snapshot diligence_task export_file export_subscription file_object file_version forecast_version forecast_preparation_approval help_article help_contact imbc_request initial_migration inquiry inquiry_attachment lps_company lps_entry lps_contact lps_location manufacturer_profile migration_invitation_batch nda_acceptance nda_version news operator_request operator_relation_entry operator_relation_file operator_visit org_chart_sample organization portal_settings profile_section review_assignment review_decision route site_survey tech_spec_file test_publication works_with'.split(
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
/**
 * P1-08 (AUD-03): the public code of a stored event. One stored action `subscriptions.manage` covers every operation
 * on an Operator's subscription (its `diff.change`, or `diff.state` of the automatic pause) and the scheduled runs;
 * a policy refusal of a page or API call (`object_type = 'route'`) is an access event whatever it tried to do.
 */
const subscriptionCode = sql`case
  when a.outcome='denied' and a.object_type='route' and a.action<>'auth.gate_denied' then 'access.denied'
  when a.action='subscriptions.manage' and a.object_type='subscription_run' then 'export_subscription.run'
  when a.action='subscriptions.manage' and a.object_type='export_subscription' and a.outcome in ('ok','success') then
    case coalesce(a.diff->>'change',a.diff->>'state') when 'created' then 'export_subscription.created'
      when 'edited' then 'export_subscription.updated' when 'paused' then 'export_subscription.paused'
      when 'active' then 'export_subscription.resumed' when 'deleted' then 'export_subscription.deleted' else a.action end
  else a.action end`;
export const publicRow = (admin: boolean, adminFields = admin) => sql`select a.id,a.at,a.user_id,a.organization_id,c.actor_name,
coalesce(c.organization_name,case when a.action='pull_api.use' then (select left(o.name,512) from organizations o where o.id=a.organization_id) end) as organization_name,c.actor_role::text as actor_role,
case when dict.value is not null then code.value else 'unclassified' end as action,coalesce(dict.value,'other') as category,
coalesce(${JSON.stringify(kinds)}::jsonb->>code.value,'moderation') as kind,${admin ? sql`host(a.ip)` : sql`null::text`} as ip,
host(a.ip) as search_ip,
a.action as stored_action,
case a.outcome when 'ok' then 'success' when 'success' then 'success' when 'denied' then 'denied' when 'failed' then 'failed' else 'other' end as result,
case ${adminFields ? sql`when a.object_type='agar_cdp_record' then 'agar_cdp' when a.object_type='site_survey_record' then 'site_survey'` : sql``}
when a.object_type=any(${sql.param(objects)}::text[]) then a.object_type else 'unknown' end as object_type,
case when a.object_type=any(${sql.param(adminFields ? [...objects, 'agar_cdp_record', 'site_survey_record'] : objects)}::text[]) and length(a.object_id)=36 and a.object_id~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then lower(a.object_id) end as object_id
from audit_entries a cross join lateral (select ${subscriptionCode} as value) code
left join audit_event_actor_context c on c.event_id=a.id left join jsonb_each_text(${JSON.stringify(map)}::jsonb) dict on dict.key=code.value`;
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
  /** The ledger's own action code, before the public projection (P1-08). Never returned as such. */
  stored_action?: string;
  object_name?: string | null;
  [key: string]: unknown;
}
/**
 * AUD-03: the director reads the whole journal, so both readers get the object's display name; the administrator's
 * row also adds the IP (delta v1.4). P1-08 (owner's decision 05.12.2026, designer's wave 2): the director's event card
 * (detail) also carries the IP and the sanitised before/after; the director's list and CSV stay without IP.
 */
export function toEvent(r: PublicRow, admin = false): DirectorAuditEvent {
  const base = directorEvent(r), named = { ...base, object: { ...base.object, name: r.object_name ?? null } };
  return admin ? { ...named, ip: r.ip && r.ip.length <= 45 ? r.ip : null } : named;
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
/** Display names of the journal's objects for the director and the administrator (AUD-03); others stay unnamed. */
export const objectName = (reader?: string) => sql`case p.object_type
  ${reader ? sql`when 'inquiry' then public.admin_audit_inquiry_number(${reader}::uuid,p.id)
  when 'agar_cdp' then (select o.name from organizations o where o.id=p.organization_id)
  when 'site_survey' then (select o.name from organizations o where o.id=p.organization_id)
  when 'api_access' then (select o.name from organizations o where o.id=p.organization_id)` : sql``}
  when 'manufacturer_profile' then (select o.name from manufacturer_profile mp join organizations o on o.id=mp.organization_id where mp.id=p.object_id::uuid)
  when 'account' then (select coalesce(nullif(u.full_name,''),u.email) from user_accounts u where u.id=p.object_id::uuid)
  when 'organization' then (select o.name from organizations o where o.id=p.object_id::uuid)
  when 'news' then (select coalesce(n.title_i18n->>'ru',n.title_i18n->>'kk',n.title_i18n->>'en') from portal_news_item n where n.id=p.object_id::uuid)
  when 'help_article' then (select coalesce(h.title_i18n->>'ru',h.title_i18n->>'kk',h.title_i18n->>'en') from help_articles h where h.id=p.object_id::uuid)
  when 'dictionary' then (select d.name from dictionary d where d.id=p.object_id::uuid)
  when 'dictionary_entry' then coalesce(
    (select coalesce((select t.name from dictionary_entry_translation t where t.dictionary_entry_id=e.id
      order by (t.language='ru') desc,(t.language='kk') desc limit 1),e.code) from dictionary_entry e where e.id=p.object_id::uuid),
    (select coalesce(a.diff#>>'{names,ru}',a.diff#>>'{names,kk}',a.diff#>>'{names,en}',a.diff->>'code')
      from audit_entries a where a.id=p.id and a.action='dictionary.entry_deleted'))
  end`;
const states = new Set(
  'active inactive blocked invited pending draft working submitted under_review verified rejected published archived deleted open waiting replied closed approved superseded uploaded unverified green amber red under_assessment ceased planning in_process localized on_hold planned cancelled'.split(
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
  // P1-08: the state, file format and period of an Operator's subscription (no name, filters or files).
  exports: { state: new Set(SUBSCRIPTION_STATES), format: new Set(SUBSCRIPTION_FORMATS), period: new Set(SUBSCRIPTION_PERIODS) },
};

type Values = Record<string, string | number | boolean | null>;
type Check = (value: unknown) => boolean;
const oneOf = (values: readonly string[]): Check => (v) => typeof v === 'string' && values.includes(v);
const integer: Check = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const flag: Check = (v) => typeof v === 'boolean';
const emailSchema = z.email().max(254), uuidSchema = z.uuid();
const email: Check = (v) => emailSchema.safeParse(v).success;
const uuid: Check = (v) => uuidSchema.safeParse(v).success;
const state = oneOf(ACCOUNT_STATES), role = oneOf(ROLES), tier = oneOf(PROFILE_TIERS);
const subscription: Record<string, Check> = {
  state: oneOf(SUBSCRIPTION_STATES), format: oneOf(SUBSCRIPTION_FORMATS), period: oneOf(SUBSCRIPTION_PERIODS),
  reason: oneOf(['inactive_account']), version: integer, nameChanged: flag, filtersChanged: flag,
};
const specific: Record<string, Record<string, Check>> = {
  'account.blocked': { state }, 'account.unblocked': { state },
  'account.role_changed': { role }, 'account.email_changed': { email },
  'account.invited': { email, role }, 'account.invitation_resent': { queued: flag },
  'organization.created': { type: oneOf(ORGANIZATION_TYPES), isMajorOperator: flag },
  'organization.deleted': { type: oneOf(ORGANIZATION_TYPES), revokedKeys: integer },
  'organization.major_operator_changed': { isMajorOperator: flag }, 'organization.mailbox_changed': { email },
  'manufacturer.archived': { archived: flag, version: integer }, 'manufacturer.restored': { archived: flag, version: integer },
  'portal.settings_changed': { version: integer, maxFileMb: integer, idleMinutes: integer },
  'review.submit_result': { tier }, 'review.decide': { outcome: oneOf(['verified', 'rejected']) },
  'tier.edit': { tier, selected: tier, source: oneOf(['initial_review', 'manual']), surveyFloor: flag },
  'export_subscription.created': subscription, 'export_subscription.updated': subscription,
  'export_subscription.paused': subscription, 'export_subscription.resumed': subscription,
  'export_subscription.deleted': subscription,
  'export_subscription.run': { rowCount: integer, reason: oneOf(['catalog_unavailable', 'render_failed', 'storage_unavailable']) },
};
const transition: Record<string, string> = {
  'account.blocked': 'state', 'account.unblocked': 'state', 'account.role_changed': 'role',
  'account.email_changed': 'email', 'organization.mailbox_changed': 'email', 'organization.major_operator_changed': 'isMajorOperator',
};
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** AUD-03: ledger payloads also contain private notes, the original row graph and technical metadata.
 * Only named business fields with the value type for this action may cross the journal boundary. */
export function auditDiff(action: string, raw: unknown, includeLpsProfileLink = false): { before: Values | null; after: Values | null } {
  if (!Object.hasOwn(map, action) || !record(raw)) return { before: null, after: null };
  const category = map[action] as DirectorAuditEvent['category'];
  const rules: Record<string, Check> = Object.fromEntries(
    Object.entries(allowed[category] ?? {}).map(([k, set]) => [k, (v: unknown) => typeof v === 'string' && set.has(v)]),
  );
  Object.assign(rules, specific[action]);
  if (includeLpsProfileLink && action === 'lps.edit') rules.manufacturerProfileId = uuid;
  const project = (side: unknown): Values | null => {
    if (!record(side)) return null;
    const out: Values = {};
    for (const [key, check] of Object.entries(rules)) {
      if (!Object.hasOwn(side, key)) continue;
      const rawValue = side[key];
      const v = action === 'lps.edit' && key === 'status' && record(rawValue) ? rawValue.code : rawValue;
      if (v === null || ((typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') && check(v))) out[key] = v;
    }
    return Object.keys(out).length ? out : null;
  };
  const operation = subscriptionSides(action, raw);
  if (operation) return { before: project(operation.before), after: project(operation.after) };
  if ('before' in raw || 'after' in raw) return { before: project(raw.before), after: project(raw.after) };
  const field = transition[action];
  if (field && ('from' in raw || 'to' in raw))
    return { before: project({ [field]: raw.from }), after: project({ [field]: raw.to }) };
  if (action === 'tier.edit') return {
    before: project({ selected: raw.selectedBefore, tier: raw.tierBefore }),
    after: project({ selected: raw.selectedAfter, tier: raw.tierAfter, source: raw.source, surveyFloor: raw.surveyFloor }),
  };
  return { before: null, after: project(raw) };
}
/** QA-18: the administrator sees only typed fields of these operations, never ledger notes,
 * key material, news copy, filenames or the operation fingerprint. Historical writes may have no before image. */
export function adminOperationDiff(action: string, raw: unknown) {
  if (action === 'pull_api.revoked') return {before:{revoked:false},after:{revoked:true}};
  if (!record(raw)) return null;
  const agar = action === 'agar_cdp.created' || action === 'agar_cdp.updated';
  const survey = action === 'site_survey.created' || action === 'site_survey.updated';
  const news = ['news.create','news.edit','news.visibility','news.remove'].includes(action);
  if (!agar && !survey && !news) return null;
  function fields(side: unknown): Values | null {
    if (!record(side)) return null;
    const values: Values = {};
    if (agar) {
      if (oneOf(AGAR_CDP_STATUSES)(side.status)) values.status = side.status as string;
      if (side.execution_percent === null) values.executionPercent = null;
      else if ((typeof side.execution_percent === 'number' || (typeof side.execution_percent === 'string' && /^\d{1,3}(?:\.\d+)?$/.test(side.execution_percent))) &&
        Number.isFinite(Number(side.execution_percent)) && Number(side.execution_percent) >= 0 && Number(side.execution_percent) <= 100)
        values.executionPercent = Number(side.execution_percent);
    } else if (survey) {
      if (side.result === 'yes' || side.result === 'no') values.inspectionPassed = side.result === 'yes';
      for (const [key, field] of [['visit_started_on','startedOn'],['visit_ended_on','endedOn']] as const)
        if (side[key] === null || z.iso.date().safeParse(side[key]).success) values[field] = side[key] as string | null;
    } else {
      if (oneOf(['published','hidden'])(side.state)) values.state = side.state as string;
      if (oneOf(PORTAL_NEWS_CATEGORIES)(side.category)) values.category = side.category as string;
      if (side.titleChanged === true) values.titleChanged = true;
      if (side.bodyChanged === true) values.bodyChanged = true;
      if (integer(side.version)) values.version = side.version as number;
      if (typeof side.archived === 'boolean') values.archived = side.archived;
    }
    return Object.keys(values).length ? values : null;
  }
  return {before:fields(raw.before),after:fields('after' in raw ? raw.after : raw)};
}
/** P1-08, administrator only: what a refused page or API call tried to do, as a public action code. */
export function deniedRequest(stored: unknown): { before: null; after: Values | null } {
  const attempted = typeof stored === 'string' && Object.hasOwn(map, stored) ? stored : null;
  return { before: null, after: attempted ? { requestedAction: attempted } : null };
}
/** P1-08: the before/after of one subscription operation. The ledger keeps only the new state (`change`), so the
 * previous state is the one the operation leaves: a pause starts from an active subscription, a resumption from a
 * paused one. A deletion records the state, format and period it removed (wave 2; earlier rows have none). */
function subscriptionSides(action: string, raw: Record<string, unknown>) {
  const settings = { format: raw.format, period: raw.period };
  switch (action) {
    case 'export_subscription.created':
      return { before: null, after: { state: 'active', ...settings } };
    case 'export_subscription.updated':
      return {
        before: record(raw.before) ? raw.before : null,
        after: { ...(record(raw.after) ? raw.after : {}), version: raw.version, nameChanged: raw.nameChanged, filtersChanged: raw.filtersChanged },
      };
    case 'export_subscription.paused':
      return { before: { state: 'active' }, after: { state: 'paused', reason: raw.reason } };
    case 'export_subscription.resumed':
      return { before: { state: 'paused' }, after: { state: 'active' } };
    case 'export_subscription.deleted':
      // P1-08 (wave 2): the state before the deletion; nothing remains after it. Earlier rows recorded no previous state.
      return { before: record(raw.before) ? raw.before : null, after: null };
    default:
      return null;
  }
}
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
  for (const change of changes(cat ?? 'other', action === 'lps.edit' ? auditDiff(action, raw) : raw)) {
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
