import { destinationFor, type Role } from "@imbc/contracts";

/**
 * Страница после входа и шлюз роли в оболочке: сохранённый локальный адрес, если роль вправе его
 * открыть, иначе стартовая страница роли. Правило одно с сервером — `destinationFor` (OPR-31, GEN-08).
 */
export function authDestination(me: { user: { role: Role } }, returnTo: unknown = "/"): string {
  return destinationFor(me.user.role, returnTo);
}

/** MFA, responsibility and a migrated manufacturer's initial NDA share one continuation. */
export function signInDestination(
  me: { user: { role: Role }; gates: { mfa: boolean; responsibility: boolean; initialNdaRequired?: boolean; ndaRenewalRequired?:boolean } },
  returnTo: unknown = "/",
): string {
  const target = authDestination(me, returnTo);
  const back = encodeURIComponent(target);
  if (!me.gates.mfa) return `/auth/verify?returnTo=${back}`;
  if (!me.gates.responsibility) return `/auth/responsibility?returnTo=${back}`;
  if (me.gates.ndaRenewalRequired || (me.user.role === "manufacturer" && me.gates.initialNdaRequired)) return `/auth/nda?returnTo=${back}`;
  return target;
}
