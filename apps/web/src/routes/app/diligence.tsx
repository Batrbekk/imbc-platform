import { isReviewQueueOrigin } from "@/features/reviews/params";
import { can } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { useLocation, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { CompanyWorkHeader } from "@/features/company-work/header";
import { buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { DiligenceActions } from "@/features/diligence/actions";
import { readDiligence } from "@/features/diligence/api";
import { DiligenceChecks } from "@/features/diligence/checks";
import { DiligenceFailure } from "@/features/diligence/feedback";
import { DiligenceHistory } from "@/features/diligence/history";
import { DiligenceRecord } from "@/features/diligence/record";
import { diligenceAuthorityLost } from "@/features/diligence/scope";
import { profileScopeIdentity } from "@/features/profile/scope";
import { useLiveRefresh, useRefreshOrigin } from "@/lib/live-refresh";
import { useMe } from "@/lib/session";

export function DiligencePage() {
  const me = useMe();
  const { profileId = "" } = useParams();
  return <ScopedDiligencePage key={profileScopeIdentity(me.data) + ":" + profileId} />;
}
function ScopedDiligencePage() {
  const t = useTranslations("diligence"),
    records = useTranslations("imbcRecords"),
    me = useMe(),
    { profileId = "" } = useParams(),
    cache = useQueryClient();
  const from: unknown = (useLocation().state as { from?: unknown } | null)?.from;
  const role = me.data?.user.role,
    actorId = me.data?.user.id;
  const identity = profileScopeIdentity(me.data);
  const allowed =
    !me.isError &&
    me.data?.user.organizationType === "imbc" &&
    me.data.gates.mfa &&
    me.data.gates.responsibility &&
    role !== undefined &&
    ["expert", "director"].includes(role) &&
    can(role, "imbc_records.read") !== null;
  const valid = z.uuid().safeParse(profileId).success;
  const queryKey = ["diligence", actorId, profileId, "current", identity];
  const origin = useRefreshOrigin();
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => readDiligence(profileId, { signal, passive: origin.passive.current }),
    enabled: allowed && valid,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const [authorityFailure, setAuthorityFailure] = useState<unknown>(null);
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false),
    historyRef = useRef<HTMLButtonElement>(null);
  useLiveRefresh(allowed && valid && !history && !editing && authorityFailure === null &&
    !diligenceAuthorityLost(query.error) && query.data?.lastRun?.state === "waiting", 3000, () => {
      if (!query.isFetching) return origin.run(() => query.refetch({ cancelRefetch: false, throwOnError: true }));
    });
  const authorityLost = useCallback((error: unknown) => {
    if (diligenceAuthorityLost(error)) {
      setAuthorityFailure(error);
      setHistory(false);
    }
  }, []);
  const back =
    typeof from === "string" &&
    ((role === "expert" && isReviewQueueOrigin(from)) || from === `/companies/${profileId}`)
      ? from
      : role === "expert"
        ? "/reviews"
        : "/catalog";
  const expertActions = query.data && role === "expert" && can(role, "imbc_records.edit") !== null && actorId && (
    <DiligenceActions
      data={query.data}
      actorId={actorId}
      canRun={can(role, "external_checks.run") !== null}
      blocked={authorityFailure !== null}
      authorityLost={authorityLost}
      editorOpen={setEditing}
      changed={(data) => {
        cache.setQueryData(queryKey, data);
        void cache.invalidateQueries({ queryKey: ["diligence", actorId, profileId, "history"] });
      }}
    />
  );
  const backLabel = back === `/companies/${profileId}` ? records("backToCompany") : back === "/catalog" ? records("backToCatalog") : records("backToQueue");
  const showHistory = allowed && valid && !!query.data && authorityFailure === null;
  return (
    <section className="min-w-0 space-y-5" data-screen="SME-DD-COMPANY">
      <CompanyWorkHeader
        profileId={profileId}
        page="diligence"
        title={t("title")}
        back={{ to: back, label: backLabel }}
        from={back}
        actions={showHistory ? (
          <button ref={historyRef} type="button" className={buttonClass()} onClick={() => setHistory(true)}>
            <Icon name="clock-counter-clockwise" />
            <span>{t("history")}</span>
          </button>
        ) : null}
      />
      {me.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : !allowed ? (
        <p role="alert" className="text-destructive">
          {t("errors.forbidden")}
        </p>
      ) : !valid ? (
        <p role="alert">{t("errors.notFound")}</p>
      ) : query.isError && (!query.data || diligenceAuthorityLost(query.error)) ? (
        <DiligenceFailure error={query.error} retry={() => void query.refetch()} />
      ) : query.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : (
        query.data && (
          <>
            {authorityFailure === null ? (
              <>
                {query.isError && <DiligenceFailure error={query.error} retry={() => void query.refetch()} />}
                <DiligenceRecord data={query.data} />
              </>
            ) : (
              <DiligenceFailure error={authorityFailure} />
            )}
            {/* The SME editor stays mounted in one place when access is lost, so a draft is not dropped. */}
            {expertActions}
            {authorityFailure === null && <DiligenceChecks checks={query.data.checks} />}
            {history && authorityFailure === null && actorId && (
              <DiligenceHistory
                profileId={profileId}
                actorId={actorId}
                scopeIdentity={identity}
                close={() => setHistory(false)}
                finalFocus={historyRef}
              />
            )}
          </>
        )
      )}
    </section>
  );
}
