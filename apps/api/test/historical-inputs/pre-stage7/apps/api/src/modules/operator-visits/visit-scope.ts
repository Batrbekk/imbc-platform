import { Logger } from "@nestjs/common";
import { sql } from "drizzle-orm";
import type pg from "pg";
import {
  actorTransaction,
  isUuid,
  type QueueDb,
} from "../../common/actor-transaction.js";
import type { AuditService } from "../../common/audit.service.js";
import { policyForTransaction } from "../../common/policy.js";
import { ProblemException } from "../../common/problem.js";
import type { Database } from "../../database/database.module.js";
import type { AuthUser } from "../auth/auth.types.js";
export type VisitMode = "operator" | "staff_read" | "staff_edit";
export type VisitScope = {
  profileId: string;
  manufacturerOrganizationId: string;
  organizationName: string;
  operatorOrganizationId: string | null;
  canDecide: boolean;
};
export class VisitMissing extends ProblemException {
  constructor() {
    super(404, "not_found", "Не найдено");
  }
}
class Denied extends ProblemException {
  constructor() {
    super(403, "forbidden", "Нет прав на визиты оператора.");
  }
}
const logger = new Logger("OperatorVisits");
/** Persisted actor/org/policy proof is in the same locked transaction as owner projection and writes. */
export async function runVisitAction<T>(
  pool: pg.Pool,
  audit: AuditService,
  actor: AuthUser,
  p: string,
  mode: VisitMode,
  route: string,
  ip: string | null,
  work: (tx: Database, queueDb: QueueDb, scope: VisitScope) => Promise<T>,
): Promise<T> {
  const action =
    mode === "operator"
      ? "operator_marks.write"
      : mode === "staff_edit"
        ? "imbc_records.edit"
        : "imbc_records.read";
  try {
    return await actorTransaction(
      pool,
      audit,
      actor,
      { action, route, ip },
      async (tx, queueDb) => {
        const actual = (
          await tx.execute<{
            role: AuthUser["role"];
            organizationId: string;
            type: string;
          }>(sql`select a.role,a.organization_id as "organizationId",o.type
   from user_accounts a join organizations o on o.id=a.organization_id where a.id=${actor.id} and a.state='active' for share of o`)
        ).rows[0];
        if (
          !actual ||
          actual.role !== actor.role ||
          actual.organizationId !== actor.organizationId ||
          actual.type !== actor.organizationType
        )
          throw new Denied();
        const policy = await policyForTransaction(tx);
        if (mode === "operator") {
          if (
            actual.role !== "operator" ||
            actual.type !== "operator" ||
            policy.can(actual.role, action, "d_operator") !== "own" ||
            policy.can(actual.role, "catalog.search", "a_register") !==
              "visible"
          )
            throw new Denied();
        } else if (
          actual.type !== "imbc" ||
          !["expert", "director"].includes(actual.role) ||
          (mode === "staff_edit" && actual.role !== "expert") ||
          policy.can(actual.role, action, "c_imbc") !== "all"
        )
          throw new Denied();
        if (!isUuid(p)) throw new VisitMissing();
        const scope = (
          await tx.execute<{
            profileId: string;
            manufacturerOrganizationId: string;
            organizationName: string;
          }>(sql`select p.id as "profileId",p.organization_id as "manufacturerOrganizationId",o.name as "organizationName"
   from manufacturer_profile p join organizations o on o.id=p.organization_id and o.type='manufacturer' where p.id=${p} for no key update of p`)
        ).rows[0];
        if (!scope) throw new VisitMissing();
        if (
          mode === "operator" &&
          !(
            await tx.execute<{ visible: boolean }>(
              sql`select operator_note_visible_profile(${scope.profileId},${scope.manufacturerOrganizationId}) as visible`,
            )
          ).rows[0]?.visible
        )
          throw new VisitMissing();
        return work(tx, queueDb, {
          ...scope,
          operatorOrganizationId:
            mode === "operator" ? actual.organizationId : null,
          canDecide:
            actual.role === "expert" &&
            policy.can(actual.role, "imbc_records.edit", "c_imbc") === "all",
        });
      },
    );
  } catch (error) {
    if (error instanceof VisitMissing || error instanceof Denied)
      try {
        await audit.record({
          userId: actor.id,
          organizationId: actor.organizationId,
          action,
          objectType: "route",
          objectId: route,
          outcome: "denied",
          ip,
        });
      } catch {
        logger.warn("Visit denial audit unavailable");
      }
    throw error;
  }
}
