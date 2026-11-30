import type { CatalogFilter } from '@imbc/contracts';
import { or, sql, type SQL } from 'drizzle-orm';
import type { PolicyEngine } from '../../common/policy.js';
import { ProblemException } from '../../common/problem.js';
import type { AuthUser } from '../auth/auth.types.js';

const denied = () => new ProblemException(403, 'forbidden', 'Нет прав на это действие');

/** The account/organisation was verified for the current transaction by catalogSnapshot or the scheduled worker. */
export function privateWorkTenant(filters: CatalogFilter, actor?: AuthUser, policy?: PolicyEngine): string | null {
  if (!filters.work?.length) return null;
  if (actor?.role !== 'operator' || actor.organizationType !== 'operator' ||
      policy?.can('operator', 'operator_notes.read', 'd_operator') !== 'own' ||
      policy.can('operator', 'operator_marks.write', 'd_operator') !== 'own' ||
      policy.can('operator', 'catalog.search', 'a_register') !== 'visible') throw denied();
  return actor.organizationId;
}

/** Only a boolean is used by the public/catalogue query. Earlier records are moved into the section by migration 0107. */
export function privateWorkSelection(kinds: NonNullable<CatalogFilter['work']>, owner: string | null, profile: SQL): SQL {
  if (!owner) throw denied(); // Also prevents a pull API key from evaluating a user's private selection.
  const owned = sql`from operator_company_relations r join operator_relation_entries e on e.relation_id=r.id
    where r.operator_organization_id=${owner} and r.profile_id=${profile} and e.deleted_at is null`;
  return or(...kinds.map(kind => {
    if (kind === 'cooperation') return sql`coalesce((select e.cooperation_value ${owned} and e.kind='cooperation'
      order by e.event_date desc,e.created_at desc,e.id desc limit 1),
      (select m.confirmed from works_with_mark m where m.operator_organization_id=${owner} and m.profile_id=${profile}),false)`;
    // An earlier record counts from its own table only until it is moved into the section (migration 0107), so a moved
    // record deleted in the section no longer selects the company.
    if (kind === 'visits') return sql`(exists(select 1 ${owned} and e.kind='visit')
      or exists(select 1 from operator_visit_mark m where m.operator_organization_id=${owner} and m.profile_id=${profile}
        and not exists(select 1 from operator_relation_entries x where x.migrated_from='operator_visit_mark' and x.migrated_from_id=m.id)))`;
    return sql`(exists(select 1 ${owned} and e.kind='note')
      or exists(select 1 from operator_note n where n.operator_organization_id=${owner} and n.profile_id=${profile} and n.deleted_at is null
        and not exists(select 1 from operator_relation_entries x where x.migrated_from='operator_note' and x.migrated_from_id=n.id)))`;
  }))!;
}
