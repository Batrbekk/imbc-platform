import { SMALL_SCREEN_QUERY, useSmallScreen } from "@/portal/ui/use-small-screen";
import {
  profileFreshnessReceiptSchema,
  profileFreshnessReviewSchema,
  profileFreshnessViewSchema,
  type ProfileFreshnessConfirm,
  type ProfileFreshnessView,
  type SectionKind,
} from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { meKey, useMe } from "@/lib/session";
import { isOwnProfileScopeCurrent, useOwnProfileAuthority } from "./scope";

export const FRESHNESS = "/v1/profiles/own/freshness";
const denied = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);
type Failure = "retryConfirm" | "stateChanged" | "scopeChanged" | "permissionLost" | "confirmError";
const scopeChanged = () => new ApiError(409, "quarterly_scope_changed", "Freshness scope changed");

export function useFreshnessReview(profileId: string, kind: SectionKind, generation: string | null) {
  const scope = useOwnProfileAuthority("freshness-review", profileId, kind, generation);
  const user = useMe().data?.user;
  const client = useQueryClient();
  const query = useQuery({
    queryKey: scope.queryKey,
    enabled: scope.allowed && generation !== null,
    queryFn: ({ signal }) => scope.read(signal, async () => {
      const review = profileFreshnessReviewSchema.parse(await api<unknown>(
        `/v1/profiles/own/sections/${kind}/verified`, { signal },
      ));
      if (review.accountId !== user?.id || review.organizationId !== user.organizationId ||
        review.profileId !== profileId || review.section.kind !== kind) {
        void client.invalidateQueries({ queryKey: meKey });
        throw scopeChanged();
      }
      if (review.generation !== generation) {
        void client.invalidateQueries({ queryKey: ["profile", "freshness", profileId] });
        throw new ApiError(409, "quarterly_changed", "Freshness generation changed");
      }
      return review;
    }),
  });
  return { ...query, data: generation !== null && scope.allowed && !scope.authorityDenied && !query.isError
    ? query.data : undefined, denied: scope.authorityDenied };
}

export function useFreshnessConfirmation(profileId: string) {
  const mobile=useSmallScreen();
  const authority = useOwnProfileAuthority("freshness", profileId);
  const own = useOwnProfileAuthority("own");
  const user = useMe().data?.user;
  const client = useQueryClient();
  const query = useQuery({
    queryKey: authority.queryKey,
    enabled: authority.allowed,
    staleTime: 0,
    queryFn: ({ signal }) =>
      authority.read(signal, async () => {
        // A newly verified profile may mount this summary after a passive review-state refresh.
        const state = profileFreshnessViewSchema.parse(await api<unknown>(FRESHNESS, { signal, passive: true }));
        if (state.profileId !== profileId || state.organizationId !== user?.organizationId || state.accountId !== user?.id) {
          void client.invalidateQueries({ queryKey: meKey });
          void client.invalidateQueries({ queryKey: own.queryKey, exact: true });
          throw scopeChanged();
        }
        return state;
      }),
  });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ identity: string; failure?: Failure; confirmedAt?: string }>();
  const working = useRef(false);
  const intent = useRef<ProfileFreshnessConfirm | null>(null);
  const sameIdentity = feedback?.identity === authority.identity;
  const failure = sameIdentity ? feedback.failure ?? null : null;
  const confirmedAt = sameIdentity ? feedback.confirmedAt ?? null : null;
  const view = authority.allowed && !authority.authorityDenied && !query.isError && failure !== "scopeChanged"
    ? query.data : undefined;
  const current = () => isOwnProfileScopeCurrent(client, authority.identity);
  const canConfirm = !mobile && view?.canConfirm === true && !busy && !query.isFetching && failure !== "permissionLost" &&
    failure !== "confirmError";

  async function refresh() {
    if (working.current) return;
    if (failure === "scopeChanged") await client.invalidateQueries({ queryKey: meKey });
    if (!current()) return;
    const result = await query.refetch();
    if (result.isSuccess && current()) setFeedback(undefined);
  }

  /** `true` — сервер принял подтверждение (для тоста на экране; повтор того же нажатия идемпотентен по `operationKey`). */
  async function confirm(sectionKind: SectionKind | null, reviewedGeneration?: string): Promise<boolean> {
    const state = client.getQueryState<ProfileFreshnessView>(authority.queryKey);
    const latest = state?.data;
    if (window.matchMedia(SMALL_SCREEN_QUERY).matches || !canConfirm || working.current || !current() || state?.status !== "success" || state.fetchStatus !== "idle" ||
      !latest?.canConfirm || latest.profileId !== profileId || latest.organizationId !== user?.organizationId ||
      latest.accountId !== user?.id || latest.generation !== view.generation || latest.version !== view.version ||
      (sectionKind !== null && latest.generation !== reviewedGeneration) ||
      (latest.state === "unresponsive") !== (sectionKind !== null) ||
      (sectionKind !== null && latest.confirmedSections.includes(sectionKind))) return false;

    // One explicit action owns the exact server snapshot. A transport retry reuses its UUID and
    // input; a new snapshot needs a new click and a new intent.
    const previous = intent.current;
    const expected = {
      expectedAccountId: latest.accountId,
      expectedOrganizationId: latest.organizationId,
      expectedProfileId: latest.profileId,
    };
    const request = previous && previous.expectedAccountId === expected.expectedAccountId &&
      previous.expectedOrganizationId === expected.expectedOrganizationId &&
      previous.expectedProfileId === expected.expectedProfileId && previous.generation === latest.generation &&
      previous.version === latest.version && previous.sectionKind === sectionKind
      ? previous
      : { ...expected, generation: latest.generation, version: latest.version, sectionKind, operationKey: crypto.randomUUID() };
    intent.current = request;
    working.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      const result = profileFreshnessReceiptSchema.parse(await api<unknown>(`${FRESHNESS}/confirm`, {
        method: "POST",
        json: request,
      }));
      if (result.profileId !== profileId || result.state.profileId !== profileId ||
        result.state.organizationId !== expected.expectedOrganizationId || result.sectionKind !== sectionKind) {
        throw scopeChanged();
      }
      intent.current = null;
      if (!current()) return false;
      setFeedback({ identity: authority.identity, confirmedAt: result.confirmedAt });
      // A replay receipt is historical, not necessarily the current profile. Read current state.
      await Promise.all([
        client.invalidateQueries({ queryKey: authority.queryKey, exact: true }),
        client.invalidateQueries({ queryKey: ["profile", "freshness-history", profileId] }),
        client.invalidateQueries({ queryKey: own.queryKey, exact: true }),
      ]);
      return true;
    } catch (error) {
      if (!current()) {
        intent.current = null;
        return false;
      }
      if (!(error instanceof ApiError) || error.status < 400 || error.status >= 500) {
        setFeedback({ identity: authority.identity, failure: "retryConfirm" });
        return false;
      }
      intent.current = null;
      const scopeConflict = error.code === "quarterly_scope_changed";
      setFeedback({ identity: authority.identity, failure: scopeConflict ? "scopeChanged"
        : denied(error) ? "permissionLost" : error.status === 409 ? "stateChanged" : "confirmError" });
      if (scopeConflict || denied(error)) await client.invalidateQueries({ queryKey: meKey });
      await Promise.all([
        client.invalidateQueries({ queryKey: authority.queryKey, exact: true }),
        client.invalidateQueries({ queryKey: own.queryKey, exact: true }),
      ]);
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  return { view, mobile, query, busy, failure, confirmedAt, canConfirm, authorityDenied: authority.authorityDenied, confirm, refresh };
}
