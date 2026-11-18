import { sql } from "drizzle-orm";
import { policyForTransaction } from "../../common/policy.js";
import type { FileReadRule } from "../files/file-access.js";
/** GEN-09: only a saved exact visit pin, with fresh role/org/company proof, grants bytes. */
export const operatorVisitFileReadRule: FileReadRule = async ({
  tx,
  auth,
  file,
}) => {
  if (
    file.organizationId === null ||
    file.dataClass !== "d_operator" ||
    file.purpose !== "operator_visit_file"
  )
    return { allowed: false };
  const actor = auth.user,
    actual = (
      await tx.execute<{
        role: string;
        organizationId: string;
        type: string;
      }>(sql`select a.role,a.organization_id as "organizationId",o.type
  from user_accounts a join organizations o on o.id=a.organization_id where a.id=${actor.id} and a.state='active'`)
    ).rows[0];
  if (
    !actual ||
    actual.role !== actor.role ||
    actual.organizationId !== actor.organizationId ||
    actual.type !== actor.organizationType
  )
    return { allowed: false };
  const policy = await policyForTransaction(tx),
    operator = actual.role === "operator" && actual.type === "operator",
    staff =
      actual.type === "imbc" && ["expert", "director"].includes(actual.role);
  if (operator) {
    if (
      actual.organizationId !== file.organizationId ||
      policy.can(actor.role, "operator_marks.write", "d_operator") !== "own" ||
      policy.can(actor.role, "catalog.search", "a_register") !== "visible"
    )
      return { allowed: false };
  } else if (
    !staff ||
    policy.can(actor.role, "imbc_records.read", "c_imbc") !== "all"
  )
    return { allowed: false };
  const rows = (
    await tx.execute<{
      id: string;
    }>(sql`select distinct v.id from operator_visit_mark m join manufacturer_profile p on p.id=m.profile_id and p.organization_id=m.manufacturer_organization_id
  join organizations o on o.id=p.organization_id and o.type='manufacturer' join file_version v on v.id=m.file_version_id and v.file_object_id=m.file_object_id and v.version_number=m.file_version_number
  where m.file_object_id=${file.id} and m.operator_organization_id=${file.organizationId}
  ${operator ? sql`and operator_note_visible_profile(m.profile_id,m.manufacturer_organization_id)` : sql``}`)
  ).rows;
  return rows.length
    ? { allowed: true, versions: rows.map((row) => row.id) }
    : { allowed: false };
};
