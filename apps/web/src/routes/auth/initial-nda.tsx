import {
  initialNdaStateSchema,
  LEGAL_PLACEHOLDER_MARKER,
  safeReturnTo,
  type CurrentNdaState,
  type InitialNdaDecision,
} from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { SessionExit } from "@/components/auth/session-exit";
import { SessionStatus } from "@/components/auth/session-status";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { authDestination, signInDestination } from "@/lib/auth-navigation";
import { meKey, useMe } from "@/lib/session";

import { AuthScreen } from "./auth-screen";

const initialNda = "/v1/nda/initial";

/** FC-02 first sign-in, after the password, MFA and responsibility steps. */
export function InitialNdaPage() {
  const t = useTranslations("initialNda");
  const [params] = useSearchParams();
  const returnTo = safeReturnTo(params.get("returnTo"));
  const navigate = useNavigate();
  const me = useMe();
  const next = me.data && !me.isError ? signInDestination(me.data, returnTo) : null;
  const ready =
    !!me.data &&
    !me.isError &&
    me.data.user.role === "manufacturer" &&
    me.data.gates.mfa &&
    me.data.gates.responsibility &&
    me.data.gates.initialNdaRequired === true;
  useEffect(() => {
    if (me.error instanceof ApiError && me.error.status === 401) {
      void navigate(`/login?error=session_expired&returnTo=${encodeURIComponent(returnTo)}`, { replace: true });
    } else if (!ready && next) {
      void navigate(next, { replace: true });
    }
  }, [me.error, navigate, next, ready, returnTo]);
  return (
    <AuthScreen wide title={t("title")} description={t("description")}>
      <PageTitle title={t("title")} />
      {ready && me.data ? (
        <NdaForm
          key={me.data.user.id + ":" + me.data.user.organizationId}
          accountId={me.data.user.id}
          organizationId={me.data.user.organizationId}
          target={authDestination(me.data, returnTo)}
        />
      ) : (
        <SessionStatus
          error={me.isError && !(me.error instanceof ApiError && me.error.status === 401)}
          retry={() => void me.refetch()}
        />
      )}
    </AuthScreen>
  );
}

function NdaForm({ accountId, organizationId, target }: { accountId: string; organizationId: string; target: string }) {
  const t = useTranslations("initialNda");
  const legal = useTranslations("legal");
  const format = useFormat();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const checkboxId = useId();
  const titleId = useId();
  const [tick, setTick] = useState<CurrentNdaState["nda"] | null>(null);
  const [notice, setNotice] = useState<"changed" | "acceptanceRequired" | null>(null);
  const parsedState = (body: unknown) => {
    const state = initialNdaStateSchema.parse(body);
    if (state.accountId !== accountId || state.organizationId !== organizationId)
      throw new ApiError(409, "nda_account_changed", "Agreement account changed");
    return state;
  };
  const nda = useQuery({
    queryKey: ["auth", "initial-nda", accountId, organizationId],
    queryFn: async ({ signal }) => parsedState(await api<unknown>(initialNda, { signal })),
    gcTime: 0,
    retry: false,
  });
  const accept = useMutation({
    mutationFn: async (decision: InitialNdaDecision) => {
      const state = parsedState(await api<unknown>(initialNda, { method: "POST", json: decision }));
      if (!state.accepted || !state.profileLinked || state.nda.version !== decision.versionNumber)
        throw new Error("nda_acceptance_not_linked");
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: meKey });
    },
    onError: async (error) => {
      if (
        error instanceof ApiError &&
        (error.code === "nda_version_changed" || error.code === "nda_acceptance_required")
      ) {
        setTick(null);
        setNotice(error.code === "nda_version_changed" ? "changed" : "acceptanceRequired");
        await nda.refetch();
      }
    },
  });
  const failure = nda.error ?? accept.error;
  const staleAccount = failure instanceof ApiError && failure.code === "nda_account_changed";
  const previousStep =
    failure instanceof ApiError &&
    (failure.code === "mfa_required"
      ? "/auth/verify"
      : failure.code === "responsibility_required"
        ? "/auth/responsibility"
        : failure.status === 401
          ? "/login?error=session_expired"
          : null);
  const recheckAccount = staleAccount || (failure instanceof ApiError && failure.status === 403 && !previousStep);
  useEffect(() => {
    if (recheckAccount) void qc.invalidateQueries({ queryKey: meKey });
  }, [qc, recheckAccount]);
  useEffect(() => {
    if (!previousStep) return;
    // Clear the old snapshot before another gate uses it to decide where to continue.
    let current = true;
    const back = `${previousStep.includes("?") ? "&" : "?"}returnTo=${encodeURIComponent(target)}`;
    void qc.invalidateQueries({ queryKey: meKey }).then(() => {
      if (current) void navigate(`${previousStep}${back}`, { replace: true });
    });
    return () => {
      current = false;
    };
  }, [navigate, previousStep, qc, target]);

  const state = nda.isError || previousStep || recheckAccount ? undefined : nda.data;
  const checked = !!state && tick?.version === state.nda.version && tick.body === state.nda.body;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!state || nda.isFetching || accept.isPending || (!state.accepted && !checked)) return;
    const scope = { accountId, organizationId, versionNumber: state.nda.version };
    accept.mutate(
      state.accepted ? { ...scope, intent: "link_existing" } : { ...scope, intent: "accept", accepted: true },
    );
  }
  const reason = notice ?? (state && tick !== null && !checked ? "changed" : null);
  const canContinue = !!state && !nda.isFetching && !accept.isPending && (state.accepted || checked);
  return (
    <>
      {reason && (
        <Alert>
          <AlertDescription>{t(reason)}</AlertDescription>
        </Alert>
      )}
      {recheckAccount ? (
        <div className="space-y-3">
          <Alert>
            <AlertDescription>{t(staleAccount ? "accountChanged" : "unavailable")}</AlertDescription>
          </Alert>
          <Button
            type="button"
            variant="outline"
            className="w-full"
            disabled={nda.isFetching}
            onClick={() => {
              setTick(null);
              accept.reset();
              void qc.invalidateQueries({ queryKey: meKey });
              void nda.refetch();
            }}
          >
            {t("retry")}
          </Button>
        </div>
      ) : nda.isError && !previousStep ? (
        <div className="space-y-3">
          <Alert variant="destructive">
            <AlertDescription>{t("unavailable")}</AlertDescription>
          </Alert>
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => void nda.refetch()}
            disabled={nda.isFetching}
          >
            {t("retry")}
          </Button>
        </div>
      ) : !state ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          {t("loading")}
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            {LEGAL_PLACEHOLDER_MARKER.test(state.nda.body.trimStart()) && (
              <Badge variant="secondary">{legal("placeholder")}</Badge>
            )}
            <h2 id={titleId} className="text-sm font-medium">
              {legal("nda.title", { version: format.number(state.nda.version) })}
            </h2>
            <div
              role="document"
              aria-labelledby={titleId}
              tabIndex={0}
              className="max-h-[36dvh] min-h-28 overflow-y-auto rounded-md border p-4 text-sm leading-relaxed break-words whitespace-pre-wrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {state.nda.body}
            </div>
          </div>
          {state.accepted ? (
            <p className="text-sm text-muted-foreground">{t("alreadyAccepted")}</p>
          ) : (
            <div className="flex items-start gap-3">
              <Checkbox
                id={checkboxId}
                checked={checked}
                disabled={nda.isFetching || accept.isPending}
                onCheckedChange={(value) => setTick(value ? state.nda : null)}
              />
              <Label htmlFor={checkboxId} className="leading-snug">
                {t("checkbox")}
              </Label>
            </div>
          )}
          {accept.isError && !previousStep && !reason && (
            <Alert variant="destructive">
              <AlertDescription>{t("saveError")}</AlertDescription>
            </Alert>
          )}
          <Button type="submit" size="lg" className="w-full" disabled={!canContinue}>
            {accept.isPending && <Spinner />}
            {t(state.accepted ? "continue" : "accept")}
          </Button>
        </form>
      )}
      <SessionExit />
    </>
  );
}
