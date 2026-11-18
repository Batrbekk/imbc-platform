import { randomUUID } from "node:crypto";
import { ROLES, type Role } from "@imbc/contracts";
import type pg from "pg";
import type { AuthUser } from "../../src/modules/auth/auth.types.js";
import { ORGANIZATION_TYPE } from "./organization-type.js";

/** Persisted real account/type scope; only the OIDC/session transport remains synthetic in HTTP tests. */
export async function seedFileActors(
  pool: pg.Pool,
  manufacturerOrganizationId: string,
  manufacturerAccountId?: string,
): Promise<Record<Role, AuthUser>> {
  const actors = {} as Record<Role, AuthUser>;
  const imbc = (
    await pool.query<{ id: string }>(
      "SELECT id FROM organizations WHERE type='imbc' LIMIT 1",
    )
  ).rows[0]!.id;
  for (const role of ROLES) {
    const type = ORGANIZATION_TYPE[role];
    const organizationId =
      type === "manufacturer"
        ? manufacturerOrganizationId
        : type === "imbc"
          ? imbc
          : (
              await pool.query<{ id: string }>(
                "INSERT INTO organizations(type,name) VALUES($1,$2) RETURNING id",
                [type, `File fixture ${role} ${randomUUID()}`],
              )
            ).rows[0]!.id;
    const id =
      role === "manufacturer" && manufacturerAccountId
        ? manufacturerAccountId
        : randomUUID();
    const email = `${id}@files.local`;
    await pool.query(
      "INSERT INTO user_accounts(id,organization_id,email,role,state) VALUES($1,$2,$3,$4,'active') ON CONFLICT(id) DO NOTHING",
      [id, organizationId, email, role],
    );
    actors[role] = {
      id,
      organizationId,
      organizationType: type,
      role,
      email,
      fullName: null,
      locale: "kk",
    };
  }
  return actors;
}
