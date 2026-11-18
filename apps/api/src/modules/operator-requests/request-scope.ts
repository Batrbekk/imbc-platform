import type { Action, PolicyDataClass } from "@imbc/contracts";
import { sql } from "drizzle-orm";
import type pg from "pg";
import {
  actorTransaction,
  isUuid,
  type QueueDb,
} from "../../common/actor-transaction.js";
import { AuditService } from "../../common/audit.service.js";
import { policyForTransaction } from "../../common/policy.js";
import { ProblemException } from "../../common/problem.js";
import type { Database } from "../../database/database.module.js";
import type { AuthUser } from "../auth/auth.types.js";
export type RequestMode = "operator" | "manufacturer" | "staff";
export const missing = () =>
  new ProblemException(404, "not_found", "Не найдено");
export const denied = () =>
  new ProblemException(403, "forbidden", "Нет прав на обращение");
export const conflict = () =>
  new ProblemException(
    409,
    "conflict",
    "Обращение изменилось или ключ использован для другого действия",
  );
export const requestDataClass=(mode:RequestMode):PolicyDataClass=>mode==='operator'?'d_operator':mode==='manufacturer'?'b_manufacturer':'c_imbc';
export const requestExpectedScope=(mode:RequestMode,action:Action)=>mode==='operator'?(action==='operator_request.send'?'visible':'own'):mode==='manufacturer'?'own':'all';
export async function requestCanAction(tx:Database,actor:AuthUser,mode:RequestMode,action:Action){return(await policyForTransaction(tx)).can(actor.role,action,requestDataClass(mode))===requestExpectedScope(mode,action);}
export async function requestAction<T>(
  pool: pg.Pool,
  audit: AuditService,
  actor: AuthUser,
  mode: RequestMode,
  action: Action,
  route: string,
  ip: string | null,
  work: (tx: Database, q: QueueDb) => Promise<T>,
) {
  const dataClass = requestDataClass(mode);
  try {
    return await actorTransaction(
      pool,
      audit,
      actor,
      { action, dataClass, route, ip },
      async (tx, q) => {
        const a = (
          await tx.execute<{ role: string; org: string; type: string }>(
            sql`select u.role,u.organization_id org,o.type from user_accounts u join organizations o on o.id=u.organization_id where u.id=${actor.id} and u.state='active' for share of o`,
          )
        ).rows[0];
        if (
          !a ||
          a.role !== actor.role ||
          a.org !== actor.organizationId ||
          a.type !== actor.organizationType ||
          (mode === "operator" &&
            (a.role !== "operator" || a.type !== "operator")) ||
          (mode === "manufacturer" &&
            (a.role !== "manufacturer" || a.type !== "manufacturer")) ||
          (mode === "staff" &&
            (a.type !== "imbc" || !["expert", "director"].includes(a.role)))
        )
          throw denied();
        if (!(await requestCanAction(tx,actor,mode,action))) throw denied();
        return work(tx, q);
      },
    );
  } catch (e) {
    if (e instanceof ProblemException && [403, 404].includes(e.getStatus()))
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
        /* No business retry on unavailable denial journal. */
      }
    throw e;
  }
}
export async function requestProfile(
  tx: Database,
  actor: AuthUser,
  id: string,
  visible: boolean,
) {
  if (!isUuid(id)) throw missing();
  const p = (
    await tx.execute<{ profileId: string; org: string; name: string }>(
      sql`select p.id as "profileId",p.organization_id org,o.name from manufacturer_profile p join organizations o on o.id=p.organization_id and o.type='manufacturer' where p.id=${id} for no key update of p`,
    )
  ).rows[0];
  if (!p) throw missing();
  if (visible) {
    const policy = await policyForTransaction(tx);
    if (policy.can(actor.role, "catalog.search", "a_register") !== "visible")
      throw denied();
    if (
      !(
        await tx.execute<{ ok: boolean }>(
          sql`select operator_note_visible_profile(${p.profileId},${p.org}) ok`,
        )
      ).rows[0]?.ok
    )
      throw missing();
  }
  return p;
}
