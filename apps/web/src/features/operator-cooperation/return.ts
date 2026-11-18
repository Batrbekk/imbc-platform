import type { CooperationActor } from "./api";
/** Existing local destinations only; company origins must name this exact profile. */
export function cooperationReturn(profileId: string, actor: CooperationActor, from: unknown) {
  const company = "/companies/" + encodeURIComponent(profileId);
  if (from === company) return { to: company, label: "backCompany" as const };
  if (actor.role === "expert" && typeof from === "string" && /^\/reviews(?:\?[^#\\]*)?$/.test(from) && [...from].every(char => char.codePointAt(0)! > 32))
    return { to: from, label: "backReviews" as const };
  return actor.role === "expert"
    ? { to: "/reviews", label: "backReviews" as const }
    : { to: "/catalog", label: "backCatalog" as const };
}
