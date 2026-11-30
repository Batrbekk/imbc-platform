import { StaffOperatorActivity } from "@/features/company-profile/staff-operator-activity";
import { can, type OperatorNoteRead } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { PageTitle } from "@/components/app/page-title";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Icon } from "@/portal/ui/icon";
import { buttonClass } from "@/portal/ui/button";
import { Button } from "@/components/ui/button";
import { useMe, meKey, type Me } from "@/lib/session";
import { ApiError } from "@/lib/api";
import { notesKey, readList, readNote, readActor, createNote, deleteNote, type Actor } from "./api";
import { NotesFailure } from "./feedback";
import { sameNotesActor, terminal } from "./authority";
import { assertNotesFreshTicket, type NotesFreshTicket } from "./guards";
import { NoteEditor } from "./editor";
import { NoteSnapshot } from "./snapshot";
import { NotesHistory } from "./history";
export function OperatorNotesPage({ profileId }: { profileId: string }) {
  const t = useTranslations("operatorNotes"),
    me = useMe();
  if (me.isPending) return <p role="status">{t("loading")}</p>;
  if (me.isError && (!me.data || terminal(me.error)))
    return <NotesFailure error={me.error} retry={() => void me.refetch()} />;
  const actor = me.data?.user;
  if (
    !me.data?.gates.mfa ||
    !me.data?.gates.responsibility ||
    !actor ||
    !["operator", "expert", "director"].includes(actor.role) ||
    actor.organizationType !== (actor.role === "operator" ? "operator" : "imbc") ||
    !can(actor.role, "operator_notes.read")
  )
    return <NotesFailure error={new ApiError(403, "forbidden", "")} />;
  return (
    <NotesWorkbench
      key={`${profileId}:${actor.id}:${actor.organizationId}:${actor.role}`}
      profileId={profileId}
      actor={actor}
      sessionError={me.isError ? me.error : null}
    />
  );
}
function NotesWorkbench({
  profileId,
  actor,
  sessionError,
}: {
  profileId: string;
  actor: Actor;
  sessionError: unknown;
}) {
  const t = useTranslations("operatorNotes"),
    client = useQueryClient(),
    location = useLocation(),
    [search, setSearch] = useSearchParams();
  const offsetValue = search.get("offset") ?? "0",
    offset = /^\d{1,7}$/.test(offsetValue) ? Number(offsetValue) : 0,
    valid = z.uuid().safeParse(profileId).success && offset <= 1000000;
  const [barrier, setBarrier] = useState<unknown>(null),
    [observed, setObserved] = useState<unknown>(null),
    [editing, setEditing] = useState<{ note: OperatorNoteRead | null } | null>(null),
    [history, setHistory] = useState<OperatorNoteRead | null>(null),
    [deletedReceipt, setDeletedReceipt] = useState<OperatorNoteRead | null>(null),
    [opening, setOpening] = useState(false),
    [failure, setFailure] = useState<unknown>(null);
  const lifetime = useRef({ mounted: true, retired: false, epoch: 0 }),
    expectedActor = useRef(actor),
    focus = useRef<HTMLButtonElement | null>(null),
    manufacturerOrg = useRef<string | null>(null),
    barrierRef = useRef<unknown>(null);
  useLayoutEffect(() => {
    const active = lifetime.current;
    active.mounted = true;
    // Observe the boundary synchronously, including A→B→A before a React commit.
    // Once retired, this particular Workbench lifetime can never send or publish again.
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.query.queryKey.length !== meKey.length ||
        !event.query.queryKey.every((value: unknown, index: number) => value === meKey[index])) return;
      if (!sameNotesActor(client.getQueryData<Me>(meKey), expectedActor.current)) {
        active.retired = true;
        active.epoch++;
      }
    });
    return () => {
      active.mounted = false;
      active.epoch++;
      unsubscribe();
    };
  }, [client]);
  if (sessionError !== observed) {
    setObserved(sessionError);
    if (sessionError !== null) {
      setBarrier(sessionError);
    }
  }
  useLayoutEffect(() => {
    if (sessionError === null) return;
    barrierRef.current = sessionError;
    lifetime.current.epoch++;
    void client.cancelQueries({ queryKey: notesKey(profileId, actor) });
    client.removeQueries({ queryKey: notesKey(profileId, actor) });
  }, [sessionError, profileId, actor, client]);
  const blocked = sessionError !== null || barrier !== null;
  function lost(error: unknown) {
    if (terminal(error) || !(error instanceof ApiError) || error.status >= 500) {
      if (lifetime.current.mounted) {
        setBarrier(error);
        barrierRef.current = error;
        lifetime.current.epoch++;
        void client.cancelQueries({ queryKey: notesKey(profileId, actor) });
        client.removeQueries({ queryKey: notesKey(profileId, actor) });
      }
    }
  }
  const notes = useQuery({
    queryKey: [...notesKey(profileId, actor), offset],
    enabled: valid && !blocked,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      try {
        return await readList(profileId, offset, signal);
      } catch (e) {
        // Query cancellation retires only this read; the next live read checks authority.
        if (!signal.aborted) lost(e);
        throw e;
      }
    },
  });
  if (notes.data) manufacturerOrg.current ??= notes.data.manufacturerOrganizationId;
  function begin(recovery = false): NotesFreshTicket {
    const ticket = { epoch: lifetime.current.epoch, recovery, barrier: barrierRef.current,
      meError: client.getQueryState(meKey)?.error };
    assertCurrent(ticket);
    return ticket;
  }
  function assertCurrent(ticket: NotesFreshTicket) {
    assertNotesFreshTicket(ticket, { mounted: lifetime.current.mounted, retired: lifetime.current.retired,
      epoch: lifetime.current.epoch, barrier: barrierRef.current, meError: client.getQueryState(meKey)?.error });
    if (!sameNotesActor(client.getQueryData<Me>(meKey), actor))
      throw new ApiError(403, "forbidden", "");
  }
  function currentLifetime(ticket: NotesFreshTicket | undefined) {
    return !!ticket && lifetime.current.mounted && !lifetime.current.retired &&
      ticket.epoch === lifetime.current.epoch;
  }
  async function fresh(ticket: NotesFreshTicket, write = false) {
    assertCurrent(ticket);
    const me = await readActor();
    assertCurrent(ticket);
    if (!sameNotesActor(me, actor))
      throw new ApiError(403, "forbidden", "");
    // No late Me response can overwrite a newer observed account/organisation.
    client.setQueryData(meKey, me);
    assertCurrent(ticket);
    const next = await readList(profileId, offset);
    assertCurrent(ticket);
    if (
      next.profileId !== profileId ||
      next.manufacturerOrganizationId !== (manufacturerOrg.current ?? next.manufacturerOrganizationId) ||
      (actor.role === "operator" && next.operatorOrganizationId !== actor.organizationId) ||
      (write && !next.canWrite)
    )
      throw new ApiError(403, "forbidden", "");
    client.setQueryData([...notesKey(profileId, actor), offset], next);
    return next;
  }
  async function reload() {
    let ticket: NotesFreshTicket | undefined;
    try {
      ticket = begin(true);
      await fresh(ticket, actor.role === "operator" && editing !== null);
      const refreshed = editing?.note ? await readNote(profileId, editing.note.id) : null;
      assertCurrent(ticket);
      if (refreshed && (refreshed.authorId !== actor.id || refreshed.operatorOrganizationId !== actor.organizationId))
        throw new ApiError(403, "forbidden", "");
      if (lifetime.current.mounted) {
        setBarrier(null);
        barrierRef.current = null;
        setFailure(null);
        if (refreshed) setEditing(refreshed.deletedAt !== null ? null : { note: refreshed });
      }
    } catch (e) {
      if (currentLifetime(ticket)) lost(e);
      throw e;
    }
  }
  async function open(note: OperatorNoteRead | null, button: HTMLButtonElement) {
    if (opening || editing || history || blocked) return;
    focus.current = button;
    setOpening(true);
    let ticket: NotesFreshTicket | undefined;
    try {
      ticket = begin();
      await fresh(ticket, true);
      assertCurrent(ticket);
      if (lifetime.current.mounted) setEditing({ note });
    } catch (e) {
      if (currentLifetime(ticket)) {
        lost(e);
        setFailure(e);
      }
    } finally {
      if (lifetime.current.mounted) setOpening(false);
    }
  }
  async function save(body: string, key: string) {
    let ticket: NotesFreshTicket | undefined;
    try {
      // Capture before the first await; recheck after every read and before any write.
      ticket = begin();
      await fresh(ticket, true);
      assertCurrent(ticket);
      const saved = editing?.note
        ? await deleteNote(profileId, editing.note.id, editing.note.updatedAt, key)
        : await createNote(profileId, body, key);
      assertCurrent(ticket);
      await fresh(ticket, true);
      assertCurrent(ticket);
      if (lifetime.current.mounted) {
        if (editing?.note) setDeletedReceipt(saved);
        setEditing(null);
        setFailure(null);
        void client.invalidateQueries({ queryKey: notesKey(profileId, actor) });
      }
    } catch (e) {
      if (currentLifetime(ticket)) lost(e);
      throw e;
    }
  }
  const canWrite =
      !blocked && actor.role === "operator" && notes.data?.canWrite === true && !notes.isFetching && !notes.isError,
    busy = opening || editing !== null || history !== null;
  const origin = (location.state as { from?: unknown } | null)?.from,
    companyPath = "/companies/" + encodeURIComponent(profileId),
    back = origin === companyPath ? companyPath : "/catalog";
  return (
    // Portal page frame (no prototype screen: notes are read by IMBC, OPR-22 / IMBC-04, delta v1.4).
    <section className="space-y-5" data-screen="SME-NOTES">
      <PageTitle title={t("title")} />
      <PortalPageTitle
        title={t("title")}
        subtitle={t("privateHint")}
        actions={
          <Link
            className={buttonClass()}
            to={back}
            state={back === companyPath ? { from: (location.state as { companyFrom?: unknown } | null)?.companyFrom } : undefined}
          >
            <Icon name="arrow-left" />
            <span>{t(back === companyPath ? "backCompany" : "backCatalog")}</span>
          </Link>
        }
      />
      {valid && !blocked && actor.role !== "operator" && <StaffOperatorActivity profileId={profileId} actor={actor} kind="note" />}
      {!valid ? (
        <NotesFailure error={new ApiError(404, "not_found", "")} />
      ) : blocked ? (
        <NotesFailure
          error={barrier ?? sessionError}
          retry={!editing ? () => void reload().catch(() => undefined) : undefined}
        />
      ) : notes.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : notes.isError ? (
        <NotesFailure error={notes.error} retry={() => void notes.refetch()} />
      ) : (
        notes.data && (
          <>
            <p className="text-sm">{t("immutableHint")}</p>
            {failure !== null && <NotesFailure error={failure} />}{" "}
            {actor.role === "operator" ? (
              <Button className="w-fit" disabled={!canWrite || busy} onClick={(e) => void open(null, e.currentTarget)}>
                {t("createTitle")}
              </Button>
            ) : (
              <p>{t("readOnly")}</p>
            )}
            {notes.data.items.length === 0 ? (
              <p>{t("empty")}</p>
            ) : (
              notes.data.items.map((note) => (
                <section className="imbc-card min-w-0 space-y-3 p-5" key={note.id}>
                  <NoteSnapshot note={note} />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      disabled={busy || notes.isFetching}
                      onClick={(e) => {
                        focus.current = e.currentTarget;
                        setHistory(note);
                      }}
                    >
                      {t("history")}
                    </Button>
                    {actor.role === "operator" && note.authorId === actor.id && (
                      <Button
                        variant="outline"
                        disabled={!canWrite || busy}
                        onClick={(e) => void open(note, e.currentTarget)}
                      >
                        {t("delete")}
                      </Button>
                    )}
                  </div>
                </section>
              ))
            )}
            {deletedReceipt && (
              <section className="min-w-0 space-y-3 rounded-lg border p-4">
                <p className="font-medium">{t("lastDeleted")}</p>
                <NoteSnapshot note={deletedReceipt} />
                <Button
                  variant="outline"
                  disabled={busy || notes.isFetching}
                  onClick={(e) => {
                    focus.current = e.currentTarget;
                    setHistory(deletedReceipt);
                  }}
                >
                  {t("history")}
                </Button>
              </section>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={busy || offset === 0 || notes.isFetching}
                onClick={() => setSearch({ offset: String(Math.max(0, offset - 25)) }, { state: location.state })}
              >
                {t("previous")}
              </Button>
              <Button
                variant="outline"
                disabled={busy || offset + 25 >= notes.data.total || notes.isFetching}
                onClick={() => setSearch({ offset: String(offset + 25) }, { state: location.state })}
              >
                {t("next")}
              </Button>
            </div>
          </>
        )
      )}
      {editing && (
        <NoteEditor
          note={editing.note}
          blocked={blocked}
          blockError={barrier ?? sessionError}
          reload={reload}
          save={save}
          close={() => {
            // Explicit discard fences unsent work before the destination tree commits.
            lifetime.current.epoch++;
            setEditing(null);
          }}
          focus={focus}
        />
      )}
      {history && !blocked && (
        <NotesHistory
          profileId={profileId}
          actor={actor}
          note={history}
          lost={lost}
          close={() => setHistory(null)}
          focus={focus}
        />
      )}
    </section>
  );
}
