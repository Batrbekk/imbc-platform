import { cooperationReturn } from "./return";
import { useFormat } from "@/i18n/format";
import { can, type CooperationDecision as DecisionInput } from "@imbc/contracts";
import { CancelledError, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { PageTitle } from "@/components/app/page-title";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { useMe, meKey, type Me } from "@/lib/session";
import { ApiError } from "@/lib/api";
import { sameCooperationActor, cooperationTerminal } from "./authority";
import {
  readCooperationActor,
  readCooperations,
  readCooperation,
  createCooperation,
  decideCooperation,
  readCooperationHistory,
  type CooperationActor,
  type CooperationRow,
} from "./api";
import { CooperationEditor, type CooperationDraft } from "./editor";
import { CooperationRecord } from "./record";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { DataTable } from "@/portal/ui/data-table";
import { Badge } from "@/portal/ui/badge";
import { EmptyState } from "@/portal/ui/empty-state";
import { Icon } from "@/portal/ui/icon";
import { Button as PortalButton, buttonClass } from "@/portal/ui/button";
import { CooperationFailure } from "./feedback";
import { CooperationDecision } from "./decision";
export function OperatorCooperationsPage({ profileId, staff }: { profileId: string; staff: boolean }) {
  const t = useTranslations("operatorCooperation"),
    me = useMe(),
    actor = me.data?.user;
  if (me.isPending) return <p role="status">{t("loading")}</p>;
  if (me.isError && (!me.data || cooperationTerminal(me.error))) return <CooperationFailure error={me.error} />;
  if (
    !actor ||
    !me.data?.gates.mfa ||
    !me.data.gates.responsibility ||
    !can(actor.role, staff ? "works_with.read_who" : "operator_marks.write") ||
    (staff
      ? actor.organizationType !== "imbc" || !["expert", "director"].includes(actor.role)
      : actor.role !== "operator" || actor.organizationType !== "operator")
  )
    return <CooperationFailure error={new ApiError(403, "forbidden", "")} />;
  return (
    <CooperationWorkbench
      key={`${profileId}:${staff}:${actor.id}:${actor.organizationId}:${actor.organizationType}:${actor.role}`}
      profileId={profileId}
      staff={staff}
      actor={actor}
    />
  );
}
type Ticket = {
  epoch: number;
  intent: number;
  query: object | undefined;
  dataCount: number | undefined;
  errorCount: number | undefined;
  recovery: boolean;
  barrier: unknown;
  controller: AbortController;
};
function CooperationWorkbench({ profileId, staff, actor }: { profileId: string; staff: boolean; actor: CooperationActor }) {
  const format = useFormat(),
    t = useTranslations("operatorCooperation"),
    client = useQueryClient(),
    location = useLocation(),
    [search, setSearch] = useSearchParams();
  const raw = search.get("offset") ?? "0",
    offset = /^\d{1,7}$/.test(raw) ? Number(raw) : 0,
    valid = z.uuid().safeParse(profileId).success && offset <= 1000000;
  const [mountId] = useState(() => crypto.randomUUID()),
    [barrier, setBarrier] = useState<unknown>(null),
    [editing, setEditing] = useState(false),
    [selected, setSelected] = useState<CooperationRow | null>(null),
    [history, setHistory] = useState(false),
    [failure, setFailure] = useState<unknown>(null),
    [opening, setOpening] = useState(false);
  const key = [
      "operator-cooperation",
      profileId,
      actor.id,
      actor.organizationId,
      actor.organizationType,
      actor.role,
      staff,
      mountId,
    ],
    life = useRef({ mounted: true, retired: false, epoch: 0, intent: 0 }),
    refusal = useRef<unknown>(null),
    controllers = useRef(new Set<AbortController>()),
    focus = useRef<HTMLButtonElement | null>(null);
  function block(error: unknown) {
    if (!life.current.mounted) return;
    if (cooperationTerminal(refusal.current) && !cooperationTerminal(error)) return;
    refusal.current = error;
    life.current.epoch++;
    setBarrier(error);
    for (const c of controllers.current) c.abort();
    void client.cancelQueries({ queryKey: key });
    client.removeQueries({ queryKey: key });
  }
  useLayoutEffect(() => {
    const l = life.current,
      pendingControllers = controllers.current;
    l.mounted = true;
    const subscription = client.getQueryCache().subscribe((event) => {
      if (
        event.query.queryKey.length === meKey.length &&
        event.query.queryKey.every((v: unknown, i: number) => v === meKey[i])
      ) {
        const current = client.getQueryData<Me>(meKey);
        if (!sameCooperationActor(current, actor)) {
          l.retired = true;
          block(new ApiError(403, "forbidden", ""));
        } else if (event.type === "updated" && event.action.type === "error") block(event.query.state.error);
      } else if (
        event.query.queryKey.slice(0, key.length).every((v: unknown, i: number) => v === key[i]) &&
        event.query.queryKey.length >= key.length &&
        event.query.state.status === "error" &&
        cooperationTerminal(event.query.state.error)
      )
        block(event.query.state.error);
    });
    const initial = client.getQueryState(meKey);
    if (initial?.status === "error") block(initial.error);
    return () => {
      l.mounted = false;
      l.epoch++;
      for (const c of pendingControllers) c.abort();
      subscription();
      void client.cancelQueries({ queryKey: key });
      client.removeQueries({ queryKey: key });
    };
    // This boundary's immutable actor/key is remounted on identity/tenancy/role changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, mountId]);
  const blocked = barrier !== null;
  function start(recovery = false): Ticket {
    const state = client.getQueryState(meKey),
      query = client.getQueryCache().find({ queryKey: meKey, exact: true });
    const ticket = {
      epoch: life.current.epoch,
      intent: life.current.intent,
      query,
      dataCount: state?.dataUpdateCount,
      errorCount: state?.errorUpdateCount,
      recovery,
      barrier: refusal.current,
      controller: new AbortController(),
    };
    assert(ticket);
    controllers.current.add(ticket.controller);
    return ticket;
  }
  function live(ticket: Ticket) {
    return (
      life.current.mounted &&
      !life.current.retired &&
      ticket.epoch === life.current.epoch &&
      ticket.intent === life.current.intent
    );
  }
  function assert(ticket: Ticket) {
    const state = client.getQueryState(meKey);
    if (!live(ticket) || ticket.controller.signal.aborted) throw new CancelledError({ silent: true, revert: false });
    if (
      client.getQueryCache().find({ queryKey: meKey, exact: true }) !== ticket.query ||
      state?.dataUpdateCount !== ticket.dataCount ||
      state?.errorUpdateCount !== ticket.errorCount ||
      !sameCooperationActor(client.getQueryData<Me>(meKey), actor)
    )
      throw new ApiError(403, "forbidden", "");
    if (refusal.current !== null && (!ticket.recovery || refusal.current !== ticket.barrier))
      throw new ApiError(503, "busy", "");
  }
  function assertListScope(list: Awaited<ReturnType<typeof readCooperations>>) {
    if (list.profileId !== profileId || list.items.some((row) => row.profileId !== profileId || (!staff && row.operatorOrganizationId !== actor.organizationId)))
      throw new ApiError(403, "forbidden", "");
  }
  async function proved(ticket: Ticket, write = false, id: string | null = null) {
    assert(ticket);
    const me = await readCooperationActor(ticket.controller.signal);
    assert(ticket);
    if (!sameCooperationActor(me, actor)) throw new ApiError(403, "forbidden", "");
    const list = await readCooperations(profileId, staff, offset, ticket.controller.signal);
    assert(ticket);
    assertListScope(list);
    if ((staff && write && (!("canDecide" in list) || !list.canDecide)))
      throw new ApiError(403, "forbidden", "");
    const row = id ? await readCooperation(profileId, id, staff, ticket.controller.signal) : null;
    assert(ticket);
    if (row && (row.profileId !== profileId || (!staff && row.operatorOrganizationId !== actor.organizationId)))
      throw new ApiError(403, "forbidden", "");
    return { me, list, row };
  }
  async function guarded<T>(work: (ticket: Ticket) => Promise<T>, recovery = false, signal?: AbortSignal): Promise<T> {
    const ticket = start(recovery),
      abort = () => ticket.controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    try {
      return await work(ticket);
    } catch (error) {
      if (
        live(ticket) &&
        !ticket.controller.signal.aborted &&
        (cooperationTerminal(error) || !(error instanceof ApiError) || error.status >= 500)
      )
        block(error);
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
      controllers.current.delete(ticket.controller);
    }
  }
  const tokens = useRef(new WeakMap<object, Ticket>());
  const list = useQuery({
    queryKey: [...key, offset],
    enabled: valid && !blocked,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) =>
      guarded(
        async (ticket) => {
          const next = await readCooperations(profileId, staff, offset, ticket.controller.signal);
          assert(ticket);
          assertListScope(next);
          tokens.current.set(next, ticket);
          return next;
        },
        false,
        signal,
      ),
    structuralSharing: (_old, newData) => {
      const ticket = tokens.current.get(newData as object);
      if (ticket) assert(ticket);
      return newData;
    },
  });
  async function reload() {
    return guarded(async (ticket) => {
      const proof = await proved(
        ticket,
        editing || (selected !== null && staff && actor.role === "expert"),
        selected?.id ?? null,
      );
      if (history && selected) await readCooperationHistory(profileId, selected.id, null, ticket.controller.signal);
      assert(ticket);
      // Publish only after exact same actor, lifetime and every currently required owner proof succeed.
      client.setQueryData(meKey, proof.me);
      ticket.dataCount = client.getQueryState(meKey)?.dataUpdateCount;
      ticket.errorCount = client.getQueryState(meKey)?.errorUpdateCount;
      assert(ticket);
      refusal.current = null;
      setBarrier(null);
      setFailure(null);
      if (proof.row) setSelected(proof.row);
      client.setQueryData([...key, offset], proof.list);
    }, true);
  }
  async function open(row: CooperationRow | null, button: HTMLButtonElement) {
    if (blocked || opening || editing || selected) return;
    focus.current = button;
    setOpening(true);
    try {
      await guarded(async (ticket) => {
        const proof = await proved(ticket, row === null, row?.id ?? null);
        assert(ticket);
        setFailure(null);
        if (row) setSelected(proof.row);
        else setEditing(true);
      });
    } catch (e) {
      if (life.current.mounted) setFailure(e);
    } finally {
      if (life.current.mounted) setOpening(false);
    }
  }
  function close() {
    life.current.intent++;
    for (const c of controllers.current) c.abort();
    setEditing(false);
    setSelected(null);
    setHistory(false);
  }
  async function save(body: CooperationDraft, id: string) {
    await guarded(async (ticket) => {
      await proved(ticket, true);
      assert(ticket);
      await createCooperation(profileId, body, id, ticket.controller.signal);
      assert(ticket);
      setEditing(false);
      life.current.intent++;
      void client.invalidateQueries({ queryKey: key });
    });
  }
  async function decision(body: DecisionInput, idempotency: string) {
    if (!selected || !("decision" in selected)) throw new ApiError(403, "forbidden", "");
    const original = selected;
    await guarded(async (ticket) => {
      await proved(ticket, true, original.id);
      assert(ticket);
      const next = await decideCooperation(profileId, original.id, body, idempotency, ticket.controller.signal);
      assert(ticket);
      setSelected(next);
      void client.invalidateQueries({ queryKey: key });
    });
  }
  const origin = (location.state as { from?: unknown } | null)?.from,
    back = cooperationReturn(profileId, actor, origin);
  const busy = editing || selected !== null || opening,
    canCreate = !staff && !blocked && !list.isFetching && !list.isError && !!list.data;
  return (
    // Portal page frame (no prototype screen: SME confirms OPR-19/20 marks here, delta v1.4): title, back link, table.
    <section className="space-y-5" data-screen="SME-COOPERATION">
      <PageTitle title={t("title")} />
      <PortalPageTitle
        title={list.data?.organizationName ?? t("title")}
        subtitle={t(staff ? "staffHint" : "operatorHint")}
        actions={<Link className={buttonClass()} to={back.to}><Icon name="arrow-left" /><span>{t(back.label)}</span></Link>}
      />
      {!valid ? (
        <CooperationFailure error={new ApiError(404, "not_found", "")} />
      ) : blocked ? (
        <CooperationFailure error={barrier} retry={!editing && !selected ? () => void reload().catch(() => {}) : undefined} />
      ) : list.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : list.isError ? (
        <CooperationFailure error={list.error} retry={() => void reload().catch(() => {})} />
      ) : (
        list.data && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="section-title">{t("title")}</h2>
              <Badge label={t("majorCount", { count: format.number(list.data.confirmedMajorCount) })} tone="info" />
            </div>
            {canCreate && (
              <Button className="w-fit" disabled={busy} onClick={(e) => void open(null, e.currentTarget)}>
                {t("create")}
              </Button>
            )}
            {list.data.items.length === 0 ? (
              <EmptyState icon="handshake" title={t("empty")} />
            ) : (
              <DataTable
                rows={list.data.items}
                rowKey={(row) => row.id}
                empty={t("empty")}
                columns={[
                  ...(staff ? [{ id: "operator", header: t("operator"), cell: (row: CooperationRow) => ("operatorOrganizationName" in row ? row.operatorOrganizationName : "—") }] : []),
                  { id: "requested", header: t("requested"), cell: (row: CooperationRow) => t(row.requested ? "yes" : "no") },
                  { id: "confirmed", header: t("confirmed"), cell: (row: CooperationRow) => t(row.confirmed === null ? "unconfirmed" : row.confirmed ? "yes" : "no") },
                  { id: "author", header: t("recordedBy"), cell: (row: CooperationRow) => (
                    <div className="sme-cell"><strong>{row.requestedByName ?? t("unknownAuthor")}</strong><small>{format.dateTime(row.requestedAt)}</small></div>) },
                  { id: "decision", header: t(staff ? "decision" : "waiting"), cell: (row: CooperationRow) =>
                    "decision" in row
                      ? <Badge label={t(`states.${row.decision}`)} tone={row.decision === "validated" ? "success" : row.decision === "rejected" ? "danger" : "warning"} />
                      : <Badge label={t(row.pending ? "pending" : "complete")} tone={row.pending ? "warning" : "success"} /> },
                ]}
                rowActions={(row) => (
                  <PortalButton small icon="arrow-right" label={t("details")} disabled={busy} onClick={(e) => void open(row, e.currentTarget)} />
                )}
              />
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                disabled={busy || offset === 0}
                onClick={() => {
                  const next = new URLSearchParams(search);
                  next.set("offset", String(Math.max(0, offset - 25)));
                  setSearch(next);
                }}
              >
                {t("previous")}
              </Button>
              <span>{t("total", { count: format.number(list.data.total) })}</span>
              <Button
                variant="outline"
                disabled={busy || offset + 25 >= list.data.total}
                onClick={() => {
                  const next = new URLSearchParams(search);
                  next.set("offset", String(offset + 25));
                  setSearch(next);
                }}
              >
                {t("next")}
              </Button>
            </div>
          </>
        )
      )}
      {!blocked && failure !== null && <CooperationFailure error={failure} />}
      {editing && (
        <CooperationEditor
          blocked={blocked}
          error={barrier}
          save={save}
          row={(list.data?.items[0] as import("@imbc/contracts").CooperationOwnMark | undefined) ?? null}
          canDecide
          reload={reload}
          close={close}
          focus={focus}
        />
      )}
      {selected && !history && staff && "decision" in selected && (
        <CooperationDecision
          row={selected}
          canDecide={
            actor.role === "expert" &&
            "canDecide" in (list.data ?? {}) &&
            (list.data as { canDecide: boolean }).canDecide
          }
          blocked={blocked}
          error={barrier}
          save={decision}
          reload={reload}
          close={close}
          focus={focus}
          openHistory={() => setHistory(true)}
        />
      )}
      {selected && !staff && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v) close();
          }}
        >
          <DialogContent
            showCloseButton={false}
            finalFocus={focus}
            className="max-h-[90dvh] min-w-0 grid-cols-[minmax(0,1fr)] overflow-y-auto"
          >
            <DialogHeader>
              <DialogTitle>{t("details")}</DialogTitle>
              <DialogDescription>{t("immutable")}</DialogDescription>
            </DialogHeader>
            {blocked ? (
              <CooperationFailure error={barrier} retry={() => void reload().catch(() => {})} />
            ) : (
              <CooperationRecord row={selected} />
            )}
            <DialogFooter>
              <Button onClick={close}>{t("close")}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {selected && history && (
        <CooperationHistory
          profileId={profileId}
          id={selected.id}
          blocked={blocked}
          error={barrier}
          reload={reload}
          close={() => setHistory(false)}
          focus={focus}
          read={(before, signal) =>
            guarded(
              async (ticket) => {
                await proved(ticket, false, selected.id);
                assert(ticket);
                const data = await readCooperationHistory(profileId, selected.id, before, ticket.controller.signal);
                assert(ticket);
                return data;
              },
              false,
              signal,
            )
          }
        />
      )}
    </section>
  );
}
import { CooperationHistory } from "./history";
