import { useLayoutEffect, useRef, useState } from "react";
import { CancelledError, isCancelledError, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams, useLocation } from "react-router";
import { useTranslations } from "use-intl";
import { can, companyPageSchema, type RequestCapabilities } from "@imbc/contracts";
import { PageTitle } from "@/components/app/page-title";
import { Button, buttonVariants } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFormat } from "@/i18n/format";
import { meKey, useMe, type Me } from "@/lib/session";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  readRequests,
  readRequest,
  readRequestActor,
  saveRequest,
  type RequestRow,
  type RequestPage,
  type RequestAudience,
  type RequestFamily,
} from "./api";
import { RequestsFailure } from "./feedback";
import { discardIfCurrent, REQUEST_REFRESH_MS, useLiveRefresh, useRefreshOrigin } from "@/lib/live-refresh";
import {requestTerminal} from "./authority";
import { RequestRecord } from "./record";
import { RequestEditor } from "./editor";
type Actor = Me["user"];
const same = (me: Me | undefined, a: Actor) =>
  !!me &&
  me.gates.mfa &&
  me.gates.responsibility &&
  me.user.id === a.id &&
  me.user.organizationId === a.organizationId &&
  me.user.organizationType === a.organizationType &&
  me.user.role === a.role;
export function RequestsPage({ family, audience }: { family: RequestFamily; audience: RequestAudience }) {
  const me = useMe(),
    t = useTranslations("operatorRequests"),
    a = me.data?.user;
  if (me.isPending) return <p role="status">{t("loading")}</p>;
  if (me.isError && (!me.data || requestTerminal(me.error))) return <RequestsFailure error={me.error} />;
  const action = family === "imbc" ? "imbc_request.read" : "operator_request.read",
    cls = audience === "operator" ? "d_operator" : audience === "manufacturer" ? "b_manufacturer" : "c_imbc";
  if (
    !a ||
    !same(me.data, a) ||
    !can(a.role, action, cls) ||
    (audience === "operator" && (a.role !== "operator" || a.organizationType !== "operator")) ||
    (audience === "manufacturer" && (a.role !== "manufacturer" || a.organizationType !== "manufacturer")) ||
    (audience === "staff" && (!["expert", "director"].includes(a.role) || a.organizationType !== "imbc"))
  )
    return <RequestsFailure error={new ApiError(403, "forbidden", "")} />;
  return (
    <RequestWorkbench
      key={[a.id, a.organizationId, a.organizationType, a.role, family, audience].join(":")}
      actor={a}
      family={family}
      audience={audience}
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
  passive: boolean;
  cancelPassiveRead?: () => void;
  refusal: unknown;
  controller: AbortController;
};
function RequestWorkbench({
  actor,
  family,
  audience,
}: {
  actor: Actor;
  family: RequestFamily;
  audience: RequestAudience;
}) {
  const t = useTranslations("operatorRequests"),
    f = useFormat(),
    client = useQueryClient(),
    [params, setParams] = useSearchParams(),
    location = useLocation(),
    [mount] = useState(() => crypto.randomUUID()),
    [barrier, setBarrier] = useState<unknown>(null),
    [failure, setFailure] = useState<unknown>(null),
    [selected, setSelected] = useState<RequestRow | null>(null),
    [selectedCapabilities,setSelectedCapabilities]=useState<RequestCapabilities|undefined>(undefined),
    held=useRef<{body:string;key:string;id:string|null;profile:string|null}|null>(null),
    [editor, setEditor] = useState(false),
    [opening, setOpening] = useState(false),
    [company, setCompany] = useState<string | null>(null),
    refusal = useRef<unknown>(null),
    life = useRef({ mounted: true, retired: false, epoch: 0, intent: 0 }),
    controllers = useRef(new Set<AbortController>()),
    focus = useRef<HTMLButtonElement | null>(null);
  const raw = params.get("offset") ?? "0",
    offset = /^\d{1,7}$/.test(raw) ? Math.min(Number(raw), 2000000) : 0,
    status = ["open", "closed"].includes(params.get("status") ?? "") ? params.get("status") : null,
    profileId =
      audience === "operator" && /^[0-9a-f-]{36}$/i.test(params.get("profile") ?? "") ? params.get("profile") : null,
    q = "?offset=" + offset + "&limit=25" + (status ? "&status=" + status : "") + (profileId?"&capabilityProfileId="+profileId:""),
    key = [
      "operator-requests",
      mount,
      actor.id,
      actor.organizationId,
      actor.organizationType,
      actor.role,
      family,
      audience,
    ];
  function block(e: unknown) {
    if (!life.current.mounted) return;
    if (requestTerminal(refusal.current) && !requestTerminal(e)) return;
    refusal.current = e;
    life.current.epoch++;
    setBarrier(e);
    for (const c of controllers.current) c.abort();
    void client.cancelQueries({ queryKey: key });
    client.removeQueries({ queryKey: key });
  }
  useLayoutEffect(() => {
    const l = life.current,
      cs = controllers.current;
    l.mounted = true;
    const unsub = client.getQueryCache().subscribe((e) => {
      if (
        e.query.queryKey.length === meKey.length &&
        e.query.queryKey.every((v: unknown, i: number) => v === meKey[i])
      ) {
        if (!same(client.getQueryData<Me>(meKey), actor)) {
          l.retired = true;
          block(new ApiError(403, "forbidden", ""));
        } else if (e.type === "updated" && e.action.type === "error") block(e.query.state.error);
      } else if (
        e.query.queryKey.length >= key.length &&
        key.every((v, i) => v === e.query.queryKey[i]) &&
        e.type === "updated" &&
        e.action.type === "error" &&
        requestTerminal(e.query.state.error)
      )
        block(e.query.state.error);
    });
    const s = client.getQueryState(meKey);
    if (s?.status === "error") block(s.error);
    return () => {
      l.mounted = false;
      l.epoch++;
      for (const c of cs) c.abort();
      unsub();
      void client.cancelQueries({ queryKey: key });
      client.removeQueries({ queryKey: key });
    };
    // Actor/role/tenant are immutable for this lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, mount]);
  function live(tk: Ticket) {
    return (
      life.current.mounted &&
      !life.current.retired &&
      tk.epoch === life.current.epoch &&
      tk.intent === life.current.intent
    );
  }
  function assert(tk: Ticket) {
    if (!live(tk) || tk.controller.signal.aborted) throw new CancelledError({ silent: true, revert: false });
    const s = client.getQueryState(meKey);
    if (client.getQueryCache().find({ queryKey: meKey, exact: true }) !== tk.query || !same(client.getQueryData<Me>(meKey), actor))
      throw new ApiError(403, "forbidden", "");
    if (s?.dataUpdateCount !== tk.dataCount || s?.errorUpdateCount !== tk.errorCount) {
      // A newer valid proof of this same actor won on focus. Discard the old passive read.
      if(tk.passive && s?.status==="success" && s.errorUpdateCount===tk.errorCount) {
        tk.cancelPassiveRead?.();
        throw new CancelledError({silent:true,revert:false});
      }
      throw new ApiError(503, "busy", "");
    }
    if (refusal.current !== null && (!tk.recovery || tk.refusal !== refusal.current))
      throw new ApiError(503, "busy", "");
  }
  async function guarded<T>(work: (tk: Ticket) => Promise<T>, recovery = false, signal?: AbortSignal, passive=false, cancelPassiveRead?: () => void): Promise<T> {
    const s = client.getQueryState(meKey),
      tk: Ticket = {
        epoch: life.current.epoch,
        intent: life.current.intent,
        query: client.getQueryCache().find({ queryKey: meKey, exact: true }),
        dataCount: s?.dataUpdateCount,
        errorCount: s?.errorUpdateCount,
        recovery, passive, cancelPassiveRead,
        refusal: refusal.current,
        controller: new AbortController(),
      },
      abort = () => tk.controller.abort();
    assert(tk);
    controllers.current.add(tk.controller);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    try {
      assert(tk);
      return await work(tk);
    } catch (e) {
      if (
        !isCancelledError(e) && live(tk) &&
        !tk.controller.signal.aborted &&
        (requestTerminal(e) || !(e instanceof ApiError) || e.status >= 500)
      )
        block(e);
      throw e;
    } finally {
      signal?.removeEventListener("abort", abort);
      controllers.current.delete(tk.controller);
    }
  }
  function checkRow(row: RequestRow, id?: string) {
    if (id && row.id !== id) throw new ApiError(403, "forbidden", "");
    if (
      audience === "operator" &&
      (!("senderUserId" in row) || row.senderUserId !== actor.id || row.operatorOrganizationId !== actor.organizationId)
    )
      throw new ApiError(403, "forbidden", "");
  }
  function checkList(page: RequestPage) {
    if (page.offset !== offset || page.limit !== 25) throw new ApiError(403, "forbidden", "");
    page.items.forEach((row) => checkRow(row));
  }
  async function proof(tk: Ticket, id: string | null = null, writing = false, replay=false) {
    assert(tk);
    const me = await readRequestActor(tk.controller.signal, tk.passive);
    assert(tk);
    if (!same(me, actor)) throw new ApiError(403, "forbidden", "");
    const page = await readRequests(family, audience, q, tk.controller.signal, tk.passive);
    assert(tk);
    checkList(page);
    const detail = id ? await readRequest(family, audience, id, tk.controller.signal, tk.passive) : null;
    assert(tk);
    const row=detail?.record??null,caps=detail?.capabilities??page.capabilities;
    if (row) checkRow(row, id!);
    const permitted=replay?held.current!==null&&caps?.canReplay===true:id?audience==="manufacturer"?caps?.canReply===true:audience==="staff"&&family==="imbc"&&caps?.canAnswer===true:caps?.canSend===true;
    if(writing&&!permitted)throw new ApiError(403,"forbidden","");
    let name: string | null = null;
    if (!id && profileId && !replay) {
      const p = companyPageSchema.parse(
        await api("/v1/catalog/companies/" + profileId, { signal: tk.controller.signal, passive:tk.passive }),
      );
      assert(tk);
      if (p.profileId !== profileId) throw new ApiError(403, "forbidden", "");
      name = p.nameEn || p.nameRu;
    }
    return { me, page, row, name, caps };
  }
  const refreshOrigin = useRefreshOrigin();
  const tokens = useRef(new WeakMap<object, Ticket>()),
    list = useQuery({
      queryKey: [...key, q],
      enabled: barrier === null,
      staleTime: 0,
      refetchOnWindowFocus: false, refetchOnReconnect: false,
      gcTime: 0,
      retry: false,
      queryFn: ({ queryKey, signal }) =>
        guarded(
          async (tk) => {
            const p = await readRequests(family, audience, q, tk.controller.signal, refreshOrigin.passive.current);
            assert(tk);
            checkList(p);
            tokens.current.set(p, tk);
            return p;
          },
          false,
          signal, refreshOrigin.passive.current,
          refreshOrigin.passive.current ? discardIfCurrent(client, queryKey, signal) : undefined,
        ),
      structuralSharing: (_old, next) => {
        const tk = tokens.current.get(next as object);
        if (tk) assert(tk);
        return next;
      },
    });
  async function reload(replaceBaseline=false,replay=false,passive=false) {
    return guarded(async (tk) => {
      const p = await proof(tk, selected?.id ?? null, editor && held.current!==null && !replaceBaseline,replay);
      assert(tk);
      client.setQueryData(meKey, p.me);
      tk.dataCount = client.getQueryState(meKey)?.dataUpdateCount;
      tk.errorCount = client.getQueryState(meKey)?.errorUpdateCount;
      assert(tk);
      refusal.current = null;
      setBarrier(null);
      setFailure(null);
      client.setQueryData([...key, q], p.page);
      if (p.name) setCompany(p.name);
      setSelectedCapabilities(p.caps);
      if(p.row)setSelected(p.row);
      if(replaceBaseline)held.current=null;
    }, true, undefined, passive);
  }
  const detailChanged=useRef(false);
  function close() {
    life.current.intent++;
    for (const c of controllers.current) c.abort();
    setEditor(false);
    setSelected(null);
    setCompany(null);
    setSelectedCapabilities(undefined);
    held.current=null;
    if(detailChanged.current){detailChanged.current=false;void client.invalidateQueries({queryKey:key});}
  }
  async function open(row: RequestRow | null, button: HTMLButtonElement) {
    if (editor || opening || barrier !== null) return;
    focus.current = button;
    setOpening(true);
    try {
      await guarded(async (tk) => {
        const p = await proof(tk, row?.id ?? null, !row);
        assert(tk);
        setSelected(p.row);
        setSelectedCapabilities(p.caps);
        setCompany(p.name);
        setFailure(null);
        setEditor(true);
      });
    } catch (e) {
      if (life.current.mounted) setFailure(e);
    } finally {
      if (life.current.mounted) setOpening(false);
    }
  }
  async function save(body: unknown, idempotency: string,replay=false) {
    const id = selected?.id ?? null, next={body:JSON.stringify(body),key:idempotency,id,profile:profileId};
    if(replay&&(!held.current||Object.entries(next).some(([k,v])=>held.current![k as keyof typeof next]!==v)))throw new ApiError(403,"forbidden","");
    held.current??=next;
    try{await guarded(async (tk) => {
      await proof(tk, id, true,replay);
      assert(tk);
      const receipt = await saveRequest(family, audience, id, profileId, body, idempotency, tk.controller.signal);
      assert(tk);
      checkRow(receipt, id ?? undefined);
      close();
      void client.invalidateQueries({ queryKey: key });
    });}catch(e){if(e instanceof ApiError&&e.status===400)held.current=null;throw e;}
  }
  const caps=selectedCapabilities??list.data?.capabilities,
    canWrite=selected?selected.status==='open'&&(audience==='manufacturer'?caps?.canReply===true:audience==='staff'&&family==='imbc'&&caps?.canAnswer===true):caps?.canSend===true,
    canReplay=caps?.canReplay===true,
    canCreate=audience==='operator'&&(family==='imbc'||profileId!==null)&&list.data?.capabilities?.canSend===true,
    items = [
      { value: null, label: t("all") },
      { value: "open", label: t("open") },
      { value: "closed", label: t("closed") },
    ];
  // Keep a writing dialog and its optimistic-lock baseline frozen. Read-only detail can change
  // even when its row has just left the filtered page (for example open → closed).
  useLiveRefresh(!requestTerminal(barrier) && !opening && !editor && (list.isSuccess || barrier !== null), REQUEST_REFRESH_MS, async () => {
    if (client.getQueryState(meKey)?.fetchStatus === "fetching") return;
    if (barrier !== null) { await reload(false,false,true); return; }
    if (!list.isFetching) await refreshOrigin.run(() => list.refetch({cancelRefetch:false, throwOnError:true}));
  });
  useLiveRefresh(!requestTerminal(barrier) && editor && !!selected && selected.status === "open" && !canWrite, REQUEST_REFRESH_MS, async () => {
    if (!selected || client.getQueryState(meKey)?.fetchStatus === "fetching") return;
    if (barrier !== null) { await reload(false,false,true); return; }
    const id = selected.id;
    await guarded(async tk => {
      const fresh = await readRequest(family, audience, id, tk.controller.signal, true);
      assert(tk); checkRow(fresh.record, id);
      if(selected.updatedAt!==fresh.record.updatedAt) detailChanged.current=true;
      setSelected(fresh.record); setSelectedCapabilities(fresh.capabilities);
    }, false, undefined, true);
  });
  return (
    <div className="mx-auto flex max-w-4xl min-w-0 flex-col gap-4">
      <PageTitle title={t(family === "imbc" ? "titleImbc" : "titleManufacturer")} />
      <h1 className="text-2xl font-semibold">{t(family === "imbc" ? "titleImbc" : "titleManufacturer")}</h1>
      <nav className="flex flex-wrap gap-2">
        {audience === "staff" && (
          <Link to="/imbc/requests/reconciliation" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
            {t("reconciliation")}
          </Link>
        )}
        {profileId && (location.state as { from?: unknown } | null)?.from === "/companies/" + profileId && (
          <Link className={cn(buttonVariants({ variant: "outline", size: "sm" }))} to={"/companies/" + profileId}>
            {t("backCompany")}
          </Link>
        )}
        <Link
          className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
          to={audience === "operator" ? "/operator/requests?archive=1" : audience === "staff" ? "/imbc/requests?archive=1" : "/profile"}
        >
          {t(audience === "manufacturer" ? "backProfile" : "requests")}
        </Link>
        {audience !== "manufacturer" && (
          <Link
            className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
            to={audience === "operator" ? "/operator/requests/manufacturer?archive=1" : "/imbc/requests/operator?archive=1"}
          >
            {t("titleManufacturer")}
          </Link>
        )}
      </nav>
      <p className="text-sm text-muted-foreground">{t(audience === "manufacturer" ? "anonymousHint" : "listHint")}</p>
      {barrier !== null ? (
        <RequestsFailure error={barrier} retry={!editor ? () => void reload().catch(() => {}) : undefined} />
      ) : list.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : list.isError ? (
        <RequestsFailure error={list.error} retry={() => void reload().catch(() => {})} />
      ) : (
        list.data && (
          <>
            <div data-cabinet-result={`requests-${audience}-${family}`} className="flex flex-wrap items-end gap-3">
              <label className="min-w-0 space-y-1">
                {t("status")}
                <Select
                  items={items}
                  value={status}
                  onValueChange={(v) => {
                    const p = new URLSearchParams(params);
                    p.delete("offset");
                    if (v) p.set("status", v);
                    else p.delete("status");
                    setParams(p, { state: location.state });
                  }}
                >
                  <SelectTrigger className="w-48">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {items.map((i) => (
                      <SelectItem key={i.value ?? "all"} value={i.value}>
                        {i.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              {canCreate && (
                <Button
                  disabled={editor || opening || list.isFetching}
                  onClick={(e) => void open(null, e.currentTarget)}
                >
                  {t("create")}
                </Button>
              )}
            </div>
            {company && <p>{company}</p>}
            {list.data.items.length === 0 ? (
              <p>{t("empty")}</p>
            ) : (
              <ul className="space-y-3">
                {list.data.items.map((row) => (
                  <li key={row.id} className="min-w-0 rounded-lg border p-4">
                    <RequestRecord row={row} />
                    <Button
                      variant="outline"
                      className="mt-3"
                      disabled={editor || opening}
                      onClick={(e) => void open(row, e.currentTarget)}
                    >
                      {t("details")}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="outline"
                disabled={offset === 0 || editor}
                onClick={() => {
                  const p = new URLSearchParams(params);
                  p.set("offset", String(Math.max(0, offset - 25)));
                  setParams(p, { state: location.state });
                }}
              >
                {t("previous")}
              </Button>
              <span>{t("total", { total: f.number(list.data.total) })}</span>
              <Button
                variant="outline"
                disabled={offset + 25 >= list.data.total || editor}
                onClick={() => {
                  const p = new URLSearchParams(params);
                  p.set("offset", String(offset + 25));
                  setParams(p, { state: location.state });
                }}
              >
                {t("next")}
              </Button>
            </div>
          </>
        )
      )}
      {failure !== null && barrier === null && <RequestsFailure error={failure} />}
      {editor && (
        <RequestEditor
          key={selected?.id ?? "create"}
          family={family}
          audience={audience}
          row={selected}
          profileId={profileId}
          canWrite={canWrite}
          canReplay={canReplay}
          blocked={barrier !== null}
          error={barrier}
          save={save}
          reload={reload}
          close={close}
          focus={focus}
        />
      )}
    </div>
  );
}
