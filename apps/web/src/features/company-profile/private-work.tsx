import type { ReactNode } from "react";
import { useLayoutEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "use-intl";
import { recordedEngagement, type RecordedStage, type WorkKind, type WorkRow } from "@imbc/contracts";
import { useLiveRefresh, useRefreshOrigin, WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { InquiryLifetime } from "@/features/portal-inquiries/client";
import { ThreadFile } from "@/features/portal-inquiries/files";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { ProfileCard } from "./profile-card";
import { workTransport } from "./private-work-client";
import { WorkContext, usePrivateWork, type WorkSelection } from "./private-work-context";
import { WorkEditor } from "./private-work-editor";
const kinds = ["cooperation", "visit", "note"] as const;
const icons = { cooperation: "handshake", visit: "calendar-blank", note: "note-pencil" };
export function WorkProvider({
  identity,
  profile,
  name,
  bin,
  children,
}: {
  identity: string;
  profile: string;
  name: string;
  bin: string | null;
  children: ReactNode;
}) {
  const cache = useQueryClient(),
    small = useSmallScreen(),
    [instance] = useState(() => crypto.randomUUID()),
    [lifetime] = useState(() => new InquiryLifetime()),
    [selected, select] = useState<WorkSelection | null>(null);
  useLayoutEffect(() => lifetime.enter(), [lifetime]);
  const client = useMemo(
    () => workTransport(cache, identity, profile, lifetime.signal, lifetime.active),
    [cache, identity, profile, lifetime],
  );
  const origin = useRefreshOrigin();
  const query = useQuery({
    queryKey: ["private-company-work", identity, profile, instance],
    queryFn: ({ signal }) => client.list(signal, origin.passive.current),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  useLiveRefresh(!selected, WORKFLOW_REFRESH_MS, () =>
    origin.run(() => query.refetch({ throwOnError: true, cancelRefetch: false })),
  );
  const data = query.isError ? undefined : query.data;
  // P1-05 / OPR-19/20: the own mark counts at once, so the profile's «N из 3» is refreshed from the server right after
  // a change (the reload reads the same function). The card itself is patched in place: a refetch of the page would
  // unmount this section.
  const changed = async () => {
    select(null);
    await query.refetch();
    try {
      const count = await client.majorCount();
      cache.setQueriesData<unknown>({ queryKey: ["company", profile] }, (old: unknown) =>
        old && typeof old === "object" && "worksWithCount" in old ? { ...old, worksWithCount: count } : old);
    } catch {
      // The count stays as loaded; the next visit of the page reads it again.
    }
  };
  return (
    <WorkContext.Provider
      value={{
        data,
        error: query.isError,
        refresh: () => void query.refetch(),
        editable: !small && !!data,
        open: select,
        client,
      }}
    >
      {children}
      {selected && !small && data ? (
        <WorkEditor
          key={selected.kind + ":" + (selected.row?.id ?? "new") + ":" + !!selected.remove}
          {...{ profile, name, bin, client, selected }}
          current={recordedEngagement(data.engagementStage, data.cooperation)}
          close={() => select(null)}
          changed={changed}
        />
      ) : null}
    </WorkContext.Provider>
  );
}
function Audience({ privateLabel = false }: { privateLabel?: boolean }) {
  const t = useTranslations("privateWork");
  return (
    <span className="profile-operator-badge">
      <Icon name="buildings" />
      {t(privateLabel ? "audiencePrivate" : "audience")}
    </span>
  );
}
function Status({ value }: { value: RecordedStage }) {
  const t = useTranslations("privateWork");
  return (
    <Badge label={t("stage." + value)} tone={value === "none" ? "neutral" : "success"} />
  );
}
function State() {
  const w = usePrivateWork(),
    t = useTranslations("privateWork");
  return w?.error ? (
    <div role="alert" className="text-[13px] text-slate-500">
      {t("unavailable")} <Button small label={t("retry")} onClick={w.refresh} />
    </div>
  ) : (
    <p role="status" className="text-[13px] text-slate-500">
      {t("loading")}
    </p>
  );
}
export function WorkQuick({ go }: { go: () => void }) {
  const w = usePrivateWork(),
    t = useTranslations("privateWork"),
    fmt = usePortalFormat();
  if (!w) return null;
  return (
    <section className="profile-card profile-work-quick" aria-labelledby="profile-work-quick-title">
      <header className="profile-card-header">
        <h2 id="profile-work-quick-title">{t("quickTitle")}</h2>
        <Audience />
      </header>
      <div className="profile-card-body">
        {w.data ? (
          <>
            <div className="profile-work-quick-metrics">
              <Status value={recordedEngagement(w.data.engagementStage,w.data.cooperation)} />
              <span>
                {t("visits")}: <strong>{fmt.number(w.data.counts.visit)}</strong>
              </span>
              <span>
                {t("notes")}: <strong>{fmt.number(w.data.counts.note)}</strong>
              </span>
            </div>
            {w.editable ? (
              <div className="profile-work-quick-actions">
                {kinds.map((k) => (
                  <Button
                    key={k}
                    small
                    data-fa="company-form"
                    icon={k === "cooperation" ? "handshake" : "plus"}
                    label={t("short." + k)}
                    onClick={() => w.open({ kind: k })}
                  />
                ))}
              </div>
            ) : null}
          </>
        ) : (
          <State />
        )}
        <a
          className="profile-work-quick-history"
          href="#sec-work"
          data-fa="profile-anchor"
          data-fv="work"
          onClick={(e) => {
            e.preventDefault();
            go();
          }}
        >
          {t("history")} <Icon name="arrow-down" />
        </a>
      </div>
    </section>
  );
}
function Record({ r }: { r: WorkRow }) {
  const w = usePrivateWork()!,
    t = useTranslations("privateWork"),
    fmt = usePortalFormat();
  return (
    <article className="profile-work-record" data-work-record={r.id} data-work-kind={r.kind}>
      <span className="w-8 h-8 rounded-[8px] bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
        <Icon name={r.kind === "visit" ? "calendar-check" : icons[r.kind]} />
      </span>
      <div className="flex-1 min-w-0">
        <div className="profile-work-record-heading">
          <span className="font-medium text-[13px] tabular-nums">{fmt.date(r.date)}</span>
          {r.kind === "cooperation" ? <Status value={recordedEngagement(r.engagementStage,r.cooperation)} /> : null}
        </div>
        <p className="profile-work-meta">
          <span translate="no">{r.authorName ?? "—"}</span>
          {r.own ? (
            <>
              {" "}
              <strong className="profile-work-author-me">({t("you")})</strong>
            </>
          ) : null}
          {r.updatedAt ? (
            <span className="profile-work-edited">· {t("edited", { date: fmt.date(r.updatedAt) })}</span>
          ) : null}
        </p>
        {r.text ? (
          <p className="text-[13px] text-slate-700 mt-2 whitespace-pre-wrap break-words" translate="no">
            {r.text}
          </p>
        ) : null}
        {r.attachments.length ? (
          <div className="flex flex-wrap gap-1.5">
            {r.attachments.map((f) => (
              <ThreadFile variant="profile" key={f.id} client={w.client} id={r.id} file={f} />
            ))}
          </div>
        ) : null}
      </div>
      {w.editable && r.own ? (
        <div className="profile-work-record-actions">
          {/* P1-06: автор изменяет и удаляет свою запись любого вида, в том числе заметку (прототип `workControls`). */}
          {[false, true].map((del) => (
            <button
              type="button"
              key={String(del)}
              className={"profile-work-action" + (del ? " profile-work-action-delete" : "")}
              data-fa={del ? "company-work-delete" : "company-form"}
              aria-label={t(del ? "delete" : "edit")}
              title={t(del ? "delete" : "edit")}
              onClick={() => w.open({ kind: r.kind, row: r, remove: del })}
            >
              <Icon name={del ? "trash" : "pencil-simple"} />
            </button>
          ))}
        </div>
      ) : null}
    </article>
  );
}
export function WorkHistory() {
  const w = usePrivateWork(),
    t = useTranslations("privateWork");
  if (!w) return null;
  const render = (k: WorkKind) => {
    const rows = w.data?.items.filter((i) => i.kind === k) ?? [];
    return (
      <ProfileCard
        workKind={k}
        title={t("title." + k)}
        description={t("desc." + k)}
        action={
          w.editable ? (
            <Button data-fa="company-form" label={t("add." + k)} icon={icons[k]} onClick={() => w.open({ kind: k })} />
          ) : null
        }
      >
        {!w.data ? (
          <State />
        ) : (
          <>
            {/* P1-05 (owner's decision 05.12.2026): no IMBC pre-moderation — the own mark counts at once, so the card has
                no «Решение IMBC», «Запрошено» or «Подтверждённая отметка IMBC» (prototype `profileWork`). */}
            {k === "cooperation" ? (
              <div className="profile-work-current">
                <span className="text-xs text-slate-500">{t("current")}</span>
                <Status value={recordedEngagement(w.data.engagementStage,w.data.cooperation)} />
              </div>
            ) : null}
            {k === "cooperation" && !!w.data.peerMarks?.length && (
              <div className="space-y-2">
                <h3 className="text-[13px] font-medium">{t("peerMarks")}</h3>
                <dl className="space-y-2">{w.data.peerMarks.map(mark => (
                  <div key={mark.operator} className="flex flex-wrap items-center gap-2">
                    <dt translate="no">{mark.operator}</dt><dd><Status value={mark.stage} /></dd>
                  </div>
                ))}</dl>
              </div>
            )}
            {rows.length ? (
              rows.map((r) => <Record key={r.id} r={r} />)
            ) : (
              <p className={k === "cooperation" ? "profile-work-history-empty" : "text-[13px] text-slate-500"}>
                {t("empty." + k)}
              </p>
            )}
          </>
        )}
      </ProfileCard>
    );
  };
  return (
    <>
      <div className="profile-section-heading">
        <h2 tabIndex={-1} id="profile-work-title">
          {t("section")}
        </h2>
        <Audience privateLabel />
      </div>
      <div className="profile-column">
        <div className="profile-work-banner">
          <Icon name="info" />
          <span>{t("banner")}</span>
        </div>
        {render("cooperation")}
        <div className="profile-work-grid">
          {render("visit")}
          {render("note")}
        </div>
      </div>
    </>
  );
}
