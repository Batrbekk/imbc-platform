import {
  operatorVisitReadSchema,
  operatorVisitReviewReadSchema,
  type OperatorVisitRead,
  type OperatorVisitReviewRead,
  type ProfileFile,
} from "@imbc/contracts";
import { sql } from "drizzle-orm";
import { parseResponse } from "../../common/response.js";
import type { Database } from "../../database/database.module.js";
import type { VisitScope } from "./visit-scope.js";
export type VisitNative = {
  id: string;
  profile_id: string;
  manufacturer_organization_id: string;
  operator_organization_id: string;
  visited_on: string;
  file_object_id: string | null;
  file_version_id: string | null;
  file_version_number: number | null;
  recorded_by: string;
  recorded_at: string;
  decision: "waiting" | "validated" | "rejected";
  decided_by: string | null;
  decided_at: string | null;
};
export async function normalizeVisit(
  tx: Database,
  value: VisitNative,
): Promise<VisitNative> {
  return (
    await tx.execute<{ row: VisitNative }>(
      sql`select operator_visit_native_row(${JSON.stringify(value)}::jsonb) as row`,
    )
  ).rows[0]!.row;
}
export async function visitClock(
  tx: Database,
  before: VisitNative | null,
): Promise<string> {
  return (
    await tx.execute<{ at: string }>(
      sql`select to_char(greatest(clock_timestamp(),${before?.decided_at ?? before?.recorded_at ?? null}::timestamptz+interval '1 microsecond') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`,
    )
  ).rows[0]!.at;
}
export async function visitView(
  tx: Database,
  row: VisitNative,
  staff: true,
): Promise<OperatorVisitReviewRead>;
export async function visitView(
  tx: Database,
  row: VisitNative,
  staff: false,
): Promise<OperatorVisitRead>;
export async function visitView(
  tx: Database,
  row: VisitNative,
  staff: boolean,
) {
  const view = (
    await tx.execute<{ view: unknown }>(
      sql`select operator_visit_view(${JSON.stringify(row)}::jsonb,${staff}) as view`,
    )
  ).rows[0]!.view;
  return staff
    ? parseResponse(operatorVisitReviewReadSchema, view, "визит оператора")
    : parseResponse(operatorVisitReadSchema, view, "визит оператора");
}
export async function lockedVisit(
  tx: Database,
  s: VisitScope,
  id: string,
): Promise<VisitNative | null> {
  return (
    (
      await tx.execute<{
        row: VisitNative;
      }>(sql`select operator_visit_native_row(to_jsonb(n)) as row from operator_visit_mark n where n.id=${id} and n.profile_id=${s.profileId}
 and n.manufacturer_organization_id=${s.manufacturerOrganizationId} ${s.operatorOrganizationId === null ? sql`` : sql`and n.operator_organization_id=${s.operatorOrganizationId}`} for no key update`)
    ).rows[0]?.row ?? null
  );
}
/** Immutable receipt facts remain exact; only present-day byte availability/capability is projected. */
export async function visitReceiptCapabilities<T extends OperatorVisitRead>(
  tx: Database,
  row: T,
): Promise<T> {
  if (!row.file) return row;
  const f = row.file;
  const available =
    (
      await tx.execute<{
        available: boolean;
      }>(sql`select v.storage_verified_at is not null and o.purge_requested_at is null as available from file_object o join file_version v on v.file_object_id=o.id
 where o.id=${f.fileId} and o.organization_id=${row.operatorOrganizationId} and o.purpose='operator_visit_file' and o.data_class='d_operator' and v.id=${f.versionId} and v.version_number=${f.versionNumber}`)
    ).rows[0]?.available ?? false;
  const file: ProfileFile = {
    ...f,
    contentAvailable: available,
    canDownload: available,
  };
  return { ...row, file };
}
