import { initialNdaStateSchema, LEGAL_PLACEHOLDER_MARKER, type InitialNdaDecision } from "@imbc/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";

import type { RequirementsScope } from "./page-image";

/** Reuses the account-bound exact-version agreement operation also used at first sign-in. */
export function CurrentRequirementsAgreement({ scope, onAccepted }: { scope: RequirementsScope; onAccepted(): Promise<void> }) {
  const t = useTranslations("technicalRequirements");
  const format = useFormat();
  const checkbox = useId();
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
  const eligible = !!state && !LEGAL_PLACEHOLDER_MARKER.test(state.nda.body.trimStart());
  const selected = !!state && checked?.version === state.nda.version && checked.body === state.nda.body;
  const failure = nda.error ?? accept.error;
  const identityChanged = failure instanceof ApiError && failure.code === "nda_account_changed";

  return <Card>
    <CardHeader>
      <CardTitle>{t("agreementTitle")}</CardTitle>
      <CardDescription>{t("agreementDescription")}</CardDescription>
    </CardHeader>
    <CardContent className="space-y-4">
      {(nda.isPending || nda.fetchStatus !== "idle") && <p role="status">{t("loading")}</p>}
      {(failure || state && !eligible) && <Alert variant="destructive"><AlertDescription>
        {identityChanged ? t("sessionChanged") : changed ? t("agreementChanged") : t("agreementUnavailable")}
        {nda.isError && !identityChanged && <Button variant="link" onClick={() => void nda.refetch()}>{t("retry")}</Button>}
      </AlertDescription></Alert>}
      {state && eligible && <form className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        if (accept.isPending || nda.isFetching || identityChanged || (!state.accepted && !selected)) return;
        const identity = { accountId: scope.expectedAccountId, organizationId: scope.expectedOrganizationId, versionNumber: state.nda.version };
        if (state.accepted && state.profileLinked) { void onAccepted(); return; }
        accept.mutate(state.accepted ? { ...identity, intent: "link_existing" } : { ...identity, intent: "accept", accepted: true });
      }}>
        <div className="max-h-64 overflow-auto rounded-lg border p-4" tabIndex={0} aria-label={t("agreementVersion", { version: format.number(state.nda.version) })}>
          <p className="mb-3 font-medium">{t("agreementVersion", { version: format.number(state.nda.version) })}</p>
          <p className="whitespace-pre-wrap break-words">{state.nda.body}</p>
        </div>
        {!state.accepted && <div className="flex items-start gap-2">
          <Checkbox id={checkbox} checked={selected} disabled={nda.isFetching || accept.isPending || identityChanged}
            onCheckedChange={(value) => setChecked(value ? state.nda : null)} />
          <Label htmlFor={checkbox}>{t("agreementTick")}</Label>
        </div>}
        <Button type="submit" disabled={nda.isFetching || accept.isPending || identityChanged || (!state.accepted && !selected)}>
          {state.accepted ? t("agreementContinue") : t("agreementAccept")}
        </Button>
      </form>}
    </CardContent>
  </Card>;
}
