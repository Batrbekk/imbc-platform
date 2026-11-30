import { initialNdaStateSchema, type InitialNdaDecision } from "@imbc/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { ManufacturerNdaCard } from "@/features/manufacturer-portal/nda-card";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { ErrorState } from "@/portal/ui/error-state";
import { SkeletonCards } from "@/portal/ui/skeleton";

import type { RequirementsScope } from "./page-image";

/** Reuses the account-bound exact-version agreement operation also used at first sign-in. */
export function CurrentRequirementsAgreement({ scope, onAccepted }: { scope: RequirementsScope; onAccepted(): Promise<void> }) {
  const t = useTranslations("technicalRequirements");
  const lock = useTranslations("manufacturerNda");
  const format = useFormat();
  const [checked, setChecked] = useState<{ version: number; body: string } | null>(null);
  const [changed, setChanged] = useState(false);
  const endpoint = "/v1/nda/initial";
  const assertState = (body: unknown) => {
    const state = initialNdaStateSchema.parse(body);
    if (state.accountId !== scope.expectedAccountId || state.organizationId !== scope.expectedOrganizationId)
      throw new ApiError(409, "nda_account_changed", "Agreement account changed");
    return state;
  };
  const nda = useQuery({
    queryKey: ["technical-requirements", "agreement", scope.expectedAccountId, scope.expectedOrganizationId],
    queryFn: async ({ signal }) => assertState(await api<unknown>(endpoint, { signal, cache: "no-store" })),
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    gcTime: 0,
    retry: false,
  });
  const accept = useMutation({
    mutationFn: async (decision: InitialNdaDecision) => {
      const current = assertState(await api<unknown>(endpoint, { method: "POST", json: decision }));
      if (!current.accepted || !current.profileLinked || current.nda.version !== decision.versionNumber)
        throw new Error("nda_not_linked");
    },
    onSuccess: onAccepted,
    onError: async (error) => {
      if (error instanceof ApiError && error.code === "nda_version_changed") {
        setChecked(null);
        setChanged(true);
        await nda.refetch();
      }
    },
  });
  const state = nda.isError || nda.fetchStatus !== "idle" ? undefined : nda.data;
  const selected = !!state && checked?.version === state.nda.version && checked.body === state.nda.body;
  const failure = nda.error ?? accept.error;
  const identityChanged = failure instanceof ApiError && failure.code === "nda_account_changed";

  if (nda.isPending || nda.fetchStatus !== "idle") return <SkeletonCards cards={1} />;
  if (!state) return <ErrorState title={identityChanged ? t("sessionChanged") : t("agreementUnavailable")} onRetry={() => void nda.refetch()} />;
  // Временный текст NDA на стенде принимается так же, как на первом входе и перед прогнозом (FC-02):
  // раньше страница STR его отвергала и не пускала производителя к STR и к запросу AGAR.
  return <ManufacturerNdaCard
    heading={lock("standardsHeading")}
    lockedTitle={lock("standardsLocked")}
    lockedText={lock("standardsLockedText")}
    title={t("agreementVersion", { version: format.number(state.nda.version) })}
    description={t("agreementDescription")}
    body={state.nda.body}
    accepted={state.accepted}
    checked={selected}
    busy={nda.isFetching || accept.isPending || identityChanged}
    tick={t("agreementTick")}
    submitLabel={state.accepted ? t("agreementContinue") : t("agreementAccept")}
    notice={changed ? t("agreementChanged") : undefined}
    error={accept.isError && !changed ? (identityChanged ? t("sessionChanged") : t("agreementUnavailable")) : undefined}
    onTick={(value) => setChecked(value ? state.nda : null)}
    onSubmit={() => {
      if (accept.isPending || nda.isFetching || identityChanged || (!state.accepted && !selected)) return;
      const identity = { accountId: scope.expectedAccountId, organizationId: scope.expectedOrganizationId, versionNumber: state.nda.version };
      if (state.accepted && state.profileLinked) { void onAccepted(); return; }
      accept.mutate(state.accepted ? { ...identity, intent: "link_existing" } : { ...identity, intent: "accept", accepted: true });
    }}
  />;
}
