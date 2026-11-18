import { sql } from 'drizzle-orm';
import { policyForTransaction } from '../../common/policy.js';
import type { FileReadRule } from '../files/file-access.js';

/** GEN-09/IMBC-26: saved current/history exact pins only; an unbound upload grants no preview. */
export const agarCdpReportReadRule: FileReadRule = async ({ tx, auth, file }) => {
  if (file.organizationId === null || file.purpose !== 'agar_cdp_report' || file.dataClass !== 'c_imbc')
    return { allowed: false };
  const actor = (
    await tx.execute<{ role: string; organizationId: string; type: string }>(sql`
    select a.role,a.organization_id as "organizationId",o.type from user_accounts a
    join organizations o on o.id=a.organization_id where a.id=${auth.user.id} and a.state='active'`)
  ).rows[0];
  if (
    !actor ||
    !['expert', 'director'].includes(actor.role) ||
    actor.type !== 'imbc' ||
    actor.role !== auth.user.role ||
    actor.organizationId !== auth.user.organizationId
  )
    return { allowed: false };
  if ((await policyForTransaction(tx)).can(auth.user.role, 'imbc_records.read', 'c_imbc') !== 'all')
    return { allowed: false };
  // Compatibility with a previous migration boundary; missing owners never grant access.
  const available = (
    await tx.execute<{ available: boolean }>(sql`
    select to_regclass('public.agar_cdp_record') is not null
      and to_regclass('public.agar_cdp_operation') is not null as available`)
  ).rows[0]?.available;
  if (!available) return { allowed: false };
  const versions = (
    await tx.execute<{ id: string }>(sql`
    select v.id from file_version v where v.file_object_id=${file.id} and (
      exists(select 1 from agar_cdp_record r
        join manufacturer_profile p on p.id=r.profile_id and p.organization_id=r.organization_id
        join product_line_identity i on i.id=r.product_line_identity_id
          and i.profile_id=r.profile_id and i.organization_id=r.organization_id
        where r.organization_id=${file.organizationId} and r.report_file_id=${file.id}
          and r.report_file_version_id=v.id)
      or exists(select 1 from agar_cdp_operation op
        join agar_cdp_record r on r.id=op.record_id and r.profile_id=op.profile_id
          and r.organization_id=op.organization_id
        join manufacturer_profile p on p.id=op.profile_id and p.organization_id=op.organization_id
        where op.organization_id=${file.organizationId}
          and ((op.before_file_object_id=${file.id} and op.before_file_version_id=v.id)
            or (op.after_file_object_id=${file.id} and op.after_file_version_id=v.id))))
    order by v.id`)
  ).rows;
  return versions.length ? { allowed: true, versions: versions.map((v) => v.id) } : { allowed: false };
};
