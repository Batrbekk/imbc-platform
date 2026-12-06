import {
  initialNdaStateSchema,
  LEGAL_PLACEHOLDER_MARKER,
  legalTextForLocale,
  safeReturnTo,
  type CurrentNdaState,
  type InitialNdaDecision,
} from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { SessionStatus } from "@/components/auth/session-status";
import { useFormat } from "@/i18n/format";
import { api, ApiError } from "@/lib/api";
import { authDestination, signInDestination } from "@/lib/auth-navigation";
import { meKey, useMe } from "@/lib/session";
import { AuthCard } from "@/portal/auth/auth-card";
import { AuthExit } from "@/portal/auth/auth-exit";
import { AuthAgree, AuthSubmit } from "@/portal/auth/auth-parts";
import { Badge } from "@/portal/ui/badge";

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
    (me.data.user.role === "manufacturer" || me.data.gates.ndaRenewalRequired === true) &&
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
    <AuthCard wide title={t("title")} hint={t("description")}>
      <PageTitle title={t("title")} />
      {ready && me.data ? (
        <NdaForm
          key={me.data.user.id + ":" + me.data.user.organizationId}
          requireProfile={me.data.user.role==="manufacturer"&&!me.data.gates.ndaRenewalRequired}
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
    </AuthCard>
  );
}

function NdaForm({ accountId, organizationId, target,requireProfile }: { requireProfile:boolean; accountId: string; organizationId: string; target: string }) {
  const t = useTranslations("initialNda");
  const legal = useTranslations("legal");
  const locale = useLocale() as "kk" | "ru" | "en";
  const format = useFormat();
  const navigate = useNavigate();
  const qc = useQueryClient();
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
      if (!state.accepted || (requireProfile && !state.profileLinked) || state.nda.version !== decision.versionNumber)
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
  // Карточка `invite` прототипа: запись `.auth-record` с текстом соглашения, форма, согласие `.auth-agree` и кнопка.
  // Экрана NDA в прототипе нет (шаг нашего потока входа), текст лежит в записи, как список в `invite`.
  const retry = (onClick: () => void, disabled: boolean) => (
    <button type="button" className="button button--secondary auth-submit" disabled={disabled} onClick={onClick}>
      <span>{t("retry")}</span>
    </button>
  );
  return (
    <>
      {reason && (
        <p className="auth-error" role="alert">
          {t(reason)}
        </p>
      )}
      {recheckAccount ? (
        <>
          <p className="auth-error" role="alert">
            {t(staleAccount ? "accountChanged" : "unavailable")}
          </p>
          {retry(() => {
            setTick(null);
            accept.reset();
            void qc.invalidateQueries({ queryKey: meKey });
            void nda.refetch();
          }, nda.isFetching)}
        </>
      ) : nda.isError && !previousStep ? (
        <>
          <p className="auth-error" role="alert">
            {t("unavailable")}
          </p>
          {retry(() => void nda.refetch(), nda.isFetching)}
        </>
      ) : !state ? (
        <p role="status">{t("loading")}</p>
      ) : (
        <form noValidate onSubmit={submit}>
          <div className="auth-record">
            <h3 id={titleId}>{legal("nda.title", { version: format.number(state.nda.version) })}</h3>
            {/* P1-№5: the trilingual temporary NDA in the current language only. */}
            {legalTextForLocale(state.nda.body, locale) === state.nda.body && LEGAL_PLACEHOLDER_MARKER.test(state.nda.body.trimStart()) && (
              <Badge label={legal("placeholder")} tone="warning" />
            )}
            <div role="document" aria-labelledby={titleId} tabIndex={0}>
              {legalTextForLocale(state.nda.body, locale)}
            </div>
          </div>
          {state.accepted ? (
            <p>{t("alreadyAccepted")}</p>
          ) : (
            <AuthAgree
              name="nda"
              checked={checked}
              disabled={nda.isFetching || accept.isPending}
              onChange={(event) => setTick(event.target.checked ? state.nda : null)}
            >
              {t("checkbox")}
            </AuthAgree>
          )}
          {accept.isError && !previousStep && !reason && (
            <p className="auth-error" role="alert">
              {t("saveError")}
            </p>
          )}
          <AuthSubmit label={t(state.accepted ? "continue" : "accept")} pending={accept.isPending} disabled={!canContinue} />
        </form>
      )}
      <AuthExit />
    </>
  );
}
