import type { ImbcEngagementRead, ImbcNoteRead, ImbcProductContextRead, ImbcRecordRead } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { CompanyWorkHeader } from "@/features/company-work/header";
import { ProfileCard } from "@/features/company-profile/profile-card";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { Button as PortalButton } from "@/portal/ui/button";
import { EmptyState } from "@/portal/ui/empty-state";
import { Tabs } from "@/portal/ui/tabs";
import { Button } from "@/components/ui/button";
import { useMe, meKey } from "@/lib/session";
import { ApiError } from "@/lib/api";
import {
  recordsKey,
  readNotes,
  readNote,
  readEngagement,
  readContext,
  readRecordActor,
  type RecordScope,
  type HistoryTarget,
} from "./api";
import { recordsParams, recordsReturn } from "./params";
import { RecordsFailure } from "./feedback";
import { recordsAuthorityLost } from "./scope";
import { RecordSnapshot } from "./snapshot";
import { RecordsPaging } from "./paging";
import { RecordsHistory as RecordsHistoryDialog } from "./history";
import { NoteEditor, EngagementEditor, ContextEditor } from "./forms";
import { NoteText } from "./migration-text";
type EditorTarget =
  | { kind: "note"; initial: ImbcNoteRead | null }
  | { kind: "engagement"; initial: ImbcEngagementRead | null }
  | { kind: "product_context"; initial: ImbcProductContextRead | null; productIdentityId: string; productName: string };
type Editing = EditorTarget & { organizationId: string };
import { ProductsView } from "./products";
export function RecordsPage({ profileId }: { profileId: string }) {
  const t = useTranslations("imbcRecords"),
    me = useMe();
  if (me.isPending) return <p role="status">{t("loading")}</p>;
  if (me.isError && (!me.data || recordsAuthorityLost(me.error)))
    return <RecordsFailure error={me.error} retry={() => void me.refetch()} />;
  if (!me.data || !["expert", "director"].includes(me.data.user.role))
    return <RecordsFailure error={new ApiError(403, "forbidden", "")} />;
  return (
    <RecordsWorkbench
      key={`${profileId}:${me.data.user.id}:${me.data.user.role}`}
      profileId={profileId}
      actorId={me.data.user.id}
      expert={me.data.user.role === "expert"}
      sessionError={me.isError ? me.error : null}
    />
  );
}
function RecordsWorkbench({
  profileId,
  actorId,
  expert,
  sessionError,
}: {
  profileId: string;
  actorId: string;
  expert: boolean;
  sessionError: unknown;
}) {
  const t = useTranslations("imbcRecords"),
    client = useQueryClient(),
    [search, setSearch] = useSearchParams(),
    location = useLocation(),
    params = recordsParams(search),
    { view, noteOffset, productOffset, contextOffset, product } = params.value;
  const back = recordsReturn(location.state?.from, profileId, expert),
    [authority, setAuthority] = useState<unknown>(null),
    [sessionBarrier, setSessionBarrier] = useState<unknown>(null),
    [observedSessionError, setObservedSessionError] = useState<unknown>(null),
    [opening, setOpening] = useState(false),
    [failure, setFailure] = useState<unknown>(null),
    [editing, setEditing] = useState<Editing | null>(null),
    [history, setHistory] = useState<HistoryTarget | null>(null),
    [receipt, setReceipt] = useState<ImbcRecordRead | null>(null);
  const focus = useRef<HTMLButtonElement | null>(null),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const lost = useCallback(
    (error: unknown) => {
      if (!recordsAuthorityLost(error)) return;
      setAuthority(error);
      setReceipt(null);
      void client.cancelQueries({ queryKey: recordsKey(profileId, actorId) });
      client.removeQueries({ queryKey: recordsKey(profileId, actorId) });
    },
    [actorId, client, profileId, setAuthority, setReceipt],
  );
  // Keep a failed probe latched across subsequent Me success; only explicit same-actor/private-scope recovery clears it.
  if (sessionError !== observedSessionError) {
    setObservedSessionError(sessionError);
    if (sessionError !== null) {
      setSessionBarrier(sessionError);
      setReceipt(null);
    }
  }
  const accessError = sessionError ?? sessionBarrier ?? authority;
  useEffect(() => {
    if (sessionError === null) return;
    void client.cancelQueries({ queryKey: recordsKey(profileId, actorId) });
    client.removeQueries({ queryKey: recordsKey(profileId, actorId) });
  }, [sessionError, profileId, actorId, client]);
  const notes = useQuery({
    queryKey: [...recordsKey(profileId, actorId), "notes", noteOffset],
    enabled: params.valid && accessError === null,
    queryFn: async ({ signal }) => {
      try {
        return await readNotes(profileId, noteOffset, 25, signal);
      } catch (error) {
        lost(error);
        throw error;
      }
    },
    staleTime: 0,
    gcTime: 0,
  });
  const scope = notes.data ? { profileId, organizationId: notes.data.organizationId } : null,
    editorScope = editing ? { profileId, organizationId: editing.organizationId } : null,
    canEdit = expert && notes.data?.canEdit === true && !notes.isFetching && !notes.isError && accessError === null,
    busy = opening || !!editing || !!history;
  function change(patch: Record<string, string>) {
    if (busy) return;
    const next = new URLSearchParams(search);
    for (const [key, value] of Object.entries(patch)) {
      if (value === "") next.delete(key);
      else next.set(key, value);
    }
    setSearch(next, { state: location.state });
    setReceipt(null);
  }
  async function freshAccess() {
    const freshMe = await readRecordActor();
    client.setQueryData(meKey, freshMe);
    if (freshMe.user.id !== actorId || freshMe.user.role !== "expert" || freshMe.user.organizationType !== "imbc")
      throw new ApiError(403, "forbidden", "");
    const fresh = await readNotes(profileId, noteOffset, 25);
    if (
      !fresh.canEdit ||
      fresh.organizationId !== (editing?.organizationId ?? scope?.organizationId ?? fresh.organizationId)
    )
      throw new ApiError(403, "forbidden", "");
    client.setQueryData([...recordsKey(profileId, actorId), "notes", noteOffset], fresh);
    return { profileId, organizationId: fresh.organizationId };
  }
  async function retryAccess() {
    try {
      const freshMe = await readRecordActor();
      client.setQueryData(meKey, freshMe);
      if (
        freshMe.user.id !== actorId ||
        freshMe.user.role !== (expert ? "expert" : "director") ||
        freshMe.user.organizationType !== "imbc"
      )
        throw new ApiError(403, "forbidden", "");
      const fresh = await readNotes(profileId, noteOffset, 25);
      client.setQueryData([...recordsKey(profileId, actorId), "notes", noteOffset], fresh);
      if (mounted.current) {
        setAuthority(null);
        setSessionBarrier(null);
      }
    } catch (error) {
      if (mounted.current) setSessionBarrier(error);
      lost(error);
    }
  }
  async function reload(target: EditorTarget) {
    try {
      const trusted = await freshAccess(),
        row =
          target.kind === "note"
            ? target.initial
              ? await readNote(trusted, target.initial.id)
              : null
            : target.kind === "engagement"
              ? await readEngagement(trusted)
              : await readContext(trusted, target.productIdentityId);
      if (mounted.current) {
        setAuthority(null);
        setSessionBarrier(null);
      }
      return row;
    } catch (error) {
      lost(error);
      throw error;
    }
  }
  async function open(target: EditorTarget, trigger: HTMLButtonElement) {
    if (!canEdit || busy) return;
    focus.current = trigger;
    setOpening(true);
    setFailure(null);
    setReceipt(null);
    try {
      const row = await reload(target);
      if (mounted.current) setEditing({ ...target, initial: row, organizationId: scope!.organizationId } as Editing);
    } catch (error) {
      if (mounted.current) setFailure(error);
    } finally {
      if (mounted.current) setOpening(false);
    }
  }
  function showHistory(target: HistoryTarget, trigger: HTMLButtonElement) {
    if (busy) return;
    focus.current = trigger;
    setHistory(target);
  }
  function saved(row: ImbcRecordRead) {
    setEditing(null);
    setReceipt(row);
    void client.invalidateQueries({ queryKey: recordsKey(profileId, actorId) });
  }
  return (
    // Замечания владельца 06.12.2026: общая шапка страниц компании (название, компания, возврат, переходы между
    // страницами компании), вкладки портала без переноса, заметки карточками с действиями (IMBC-15, delta v1.4).
    <section className="min-w-0 space-y-5" data-screen="SME-RECORDS">
      <CompanyWorkHeader
        profileId={profileId}
        page="records"
        title={t("title")}
        company={accessError === null && notes.data ? notes.data.organizationName : undefined}
        back={{ to: back.to, label: t(back.label) }}
        from={location.state?.from}
      />
      {!params.valid ? (
        <>
          <RecordsFailure error="validation" />
          <Button variant="outline" onClick={() => setSearch({ view: "notes" }, { state: location.state })}>
            {t("resetFilters")}
          </Button>
        </>
      ) : (
        <>
          {accessError !== null ? (
            <RecordsFailure error={accessError} retry={!editing ? () => void retryAccess() : undefined} />
          ) : notes.isPending ? (
            <p role="status">{t("loading")}</p>
          ) : notes.isError ? (
            <RecordsFailure error={notes.error} retry={() => void notes.refetch()} />
          ) : scope && notes.data ? (
            <>
              <p className="section-subtitle">
                {t("privateHint")}
                {!canEdit ? <> · {t("readOnly")}</> : null}
              </p>
              {failure !== null && <RecordsFailure error={failure} />}{" "}
              {receipt && (
                <details className="min-w-0 rounded-lg border p-3">
                  <summary>{t("saveReceipt")}</summary>
                  <p className="my-3 text-sm text-muted-foreground">{t("receiptHint")}</p>
                  <RecordSnapshot row={receipt} {...scope} actorId={actorId} lost={lost} />
                </details>
              )}
              <Tabs
                scope={t("title")}
                className="records-tabs"
                items={(["notes", "engagement", "products"] as const).map((key) => [key, t(key)] as const)}
                current={view}
                onChange={(next) => change({ view: next })}
              />
              {view === "notes" && (
                <section className="min-w-0 space-y-4" role="tabpanel" aria-label={t("notes")} data-records-view="notes">
                  {expert && notes.data.items.length > 0 && (
                    <div className="records-toolbar">
                      <PortalButton
                        primary
                        icon="plus"
                        label={t("newNote")}
                        disabled={!canEdit || busy}
                        onClick={(event) => void open({ kind: "note", initial: null }, event.currentTarget)}
                      />
                    </div>
                  )}
                  {!notes.data.items.length ? (
                    <div className="imbc-card">
                      <EmptyState
                        icon="note"
                        title={t("noNotes")}
                        subtitle={t("notesEmptyHint")}
                        action={
                          expert ? (
                            <PortalButton
                              primary
                              icon="plus"
                              label={t("newNote")}
                              disabled={!canEdit || busy}
                              onClick={(event) => void open({ kind: "note", initial: null }, event.currentTarget)}
                            />
                          ) : undefined
                        }
                      />
                    </div>
                  ) : (
                    <ul className="records-notes">
                      {notes.data.items.map((row) => (
                        <NoteCard
                          key={row.id}
                          row={row}
                          actions={
                            <>
                              <PortalButton
                                small
                                icon="clock-counter-clockwise"
                                label={t("history")}
                                disabled={busy || notes.isFetching}
                                onClick={(event) => showHistory({ kind: "note", id: row.id }, event.currentTarget)}
                              />
                              {expert && (
                                <PortalButton
                                  small
                                  icon="pencil-simple"
                                  label={t("editNote")}
                                  disabled={!canEdit || busy}
                                  onClick={(event) => void open({ kind: "note", initial: row }, event.currentTarget)}
                                />
                              )}
                            </>
                          }
                        />
                      ))}
                    </ul>
                  )}
                  <RecordsPaging
                    offset={noteOffset}
                    total={notes.data.total}
                    disabled={busy || notes.isFetching}
                    change={(offset) => change({ noteOffset: String(offset) })}
                  />
                </section>
              )}
                  {view === "engagement" && (
                    <EngagementView
                      scope={scope}
                      actorId={actorId}
                      expert={expert}
                      canEdit={canEdit}
                      busy={busy}
                      lost={lost}
                      edit={(row, button) => void open({ kind: "engagement", initial: row }, button)}
                      history={(button) => showHistory({ kind: "engagement" }, button)}
                    />
                  )}
                  {view === "products" && (
                    <ProductsView
                      scope={scope}
                      actorId={actorId}
                      expert={expert}
                      canEdit={canEdit}
                      busy={busy}
                      lost={lost}
                      offset={productOffset}
                      contextOffset={contextOffset}
                      selectedId={product}
                      change={change}
                      edit={(row, id, name, button) =>
                        void open(
                          { kind: "product_context", initial: row, productIdentityId: id, productName: name },
                          button,
                        )
                      }
                      history={(id, button) => showHistory({ kind: "product_context", id }, button)}
                    />
                  )}
            </>
          ) : null}
        </>
      )}
      {editing && editorScope && (
        <>
          {editing.kind === "note" ? (
            <NoteEditor
              scope={editorScope}
              actorId={actorId}
              initial={editing.initial}
              blocked={accessError !== null}
              lost={lost}
              close={() => setEditing(null)}
              saved={saved}
              reload={() => reload(editing) as Promise<ImbcNoteRead | null>}
              focus={focus}
            />
          ) : editing.kind === "engagement" ? (
            <EngagementEditor
              scope={editorScope}
              actorId={actorId}
              initial={editing.initial}
              blocked={accessError !== null}
              lost={lost}
              close={() => setEditing(null)}
              saved={saved}
              reload={() => reload(editing) as Promise<ImbcEngagementRead | null>}
              focus={focus}
            />
          ) : (
            <ContextEditor
              scope={editorScope}
              actorId={actorId}
              initial={editing.initial}
              productIdentityId={editing.productIdentityId}
              productName={editing.productName}
              blocked={accessError !== null}
              lost={lost}
              close={() => setEditing(null)}
              saved={saved}
              reload={() => reload(editing) as Promise<ImbcProductContextRead | null>}
              focus={focus}
            />
          )}
        </>
      )}
      {history && scope && accessError === null && (
        <RecordsHistoryDialog
          scope={scope}
          actorId={actorId}
          target={history}
          close={() => setHistory(null)}
          lost={lost}
          focus={focus}
        />
      )}
    </section>
  );
}
function EngagementView({
  scope,
  actorId,
  expert,
  canEdit,
  busy,
  lost,
  edit,
  history,
}: {
  scope: RecordScope;
  actorId: string;
  expert: boolean;
  canEdit: boolean;
  busy: boolean;
  lost: (error: unknown) => void;
  edit: (row: ImbcEngagementRead | null, button: HTMLButtonElement) => void;
  history: (button: HTMLButtonElement) => void;
}) {
  const t = useTranslations("imbcRecords"),
    record = useQuery({
      queryKey: [...recordsKey(scope.profileId, actorId), "engagement"],
      queryFn: async ({ signal }) => {
        try {
          return await readEngagement(scope, signal);
        } catch (error) {
          lost(error);
          throw error;
        }
      },
      staleTime: 0,
      gcTime: 0,
    });
  const actions =
    record.data || expert ? (
      <div className="records-card-actions">
        {record.data && (
          <PortalButton
            small
            icon="clock-counter-clockwise"
            label={t("history")}
            disabled={busy || record.isFetching}
            onClick={(event) => history(event.currentTarget)}
          />
        )}
        {expert && (
          <PortalButton
            small
            primary={!record.data}
            icon="pencil-simple"
            label={t("editEngagement")}
            disabled={!canEdit || busy || record.isFetching}
            onClick={(event) => edit(record.data ?? null, event.currentTarget)}
          />
        )}
      </div>
    ) : undefined;
  return (
    <section className="min-w-0" role="tabpanel" aria-label={t("engagement")} data-records-view="engagement">
      {record.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : record.isError ? (
        <RecordsFailure error={record.error} retry={() => void record.refetch()} />
      ) : (
        <ProfileCard title={t("engagement")} action={actions}>
          {record.data ? (
            <RecordSnapshot row={record.data} {...scope} actorId={actorId} lost={lost} />
          ) : (
            <EmptyState icon="handshake" title={t("engagementEmptyTitle")} subtitle={t("noEngagement")} />
          )}
        </ProfileCard>
      )}
    </section>
  );
}

/** Заметка — карточка: тип, происхождение, автор и дата в шапке, текст целиком, действия справа (как в прототипе). */
function NoteCard({ row, actions }: { row: ImbcNoteRead; actions: React.ReactNode }) {
  const t = useTranslations("imbcRecords"),
    f = useFormat();
  return (
    <li className="imbc-card record-note" data-note-kind={row.kind}>
      <header className="record-note-header">
        <div className="record-note-meta">
          <Badge label={t(`noteKinds.${row.kind}`)} tone={row.source === "migration" ? "neutral" : "info"} />
          <span>{t(`sources.${row.source}`)}</span>
          <span>{row.authorName ?? t("unknownAuthor")}</span>
          <time dateTime={row.createdAt} title={`${t("createdAt")}: ${f.dateTime(row.createdAt)}`}>
            {f.dateNumeric(row.createdAt)}
          </time>
        </div>
        <div className="records-card-actions">{actions}</div>
      </header>
      <NoteText body={row.body} migrated={row.source === "migration"} />
      {row.updatedAt !== row.createdAt ? (
        <small className="record-note-updated">
          {t("updatedAt")}: {f.dateTime(row.updatedAt)}
        </small>
      ) : null}
    </li>
  );
}
