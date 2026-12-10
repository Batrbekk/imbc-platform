import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { catalogDownloadContext, type PortalInquiryDetail, type PortalInquiryRow } from "@imbc/contracts";
import { useMe } from "@/lib/session";
import { ApiError } from "@/lib/api";
import { REQUEST_REFRESH_MS, useLiveRefresh, useRefreshOrigin } from "@/lib/live-refresh";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { Tabs } from "@/portal/ui/tabs";
import { toast } from "@/portal/ui/toast-store";
import { Icon } from "@/portal/ui/icon";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { SkeletonCards, SkeletonTable } from "@/portal/ui/skeleton";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { usePortalFormat } from "@/portal/ui/use-portal-format";
import { ErrorState } from "@/portal/ui/error-state";
import { key as noticeFeedKey } from "@/features/portal-notices/stream";
import { inquiryNavKey } from "./nav-badge";
import { InquiryFilters } from "./filters";
import { InquiryRows } from "./rows";
import { ExpertInquiryFilters, ExpertInquiryRows } from "./expert-list";
import { Thread } from "./thread";
import { RoleCompose } from "./role-compose";
import { Compose } from "./compose";
import { keepPreviousWithin } from "@/lib/keep-previous";
import { Refreshing } from "@/portal/ui/refreshing";
import { InquiryLifetime, allowed, defaults, query, transport, refused, columns, type FilterModel } from "./client";
export type InboxRole = "operator" | "expert" | "manufacturer";
const uuid = (x: string | null) =>
  x && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(x) ? x : null;
const boundedInt = (v: string | null, def: number, max: number) =>
  v && /^\d{1,7}$/.test(v) && Number(v) <= max ? Number(v) : def;
function filtersAt(params: URLSearchParams): FilterModel {
  return {
    ...defaults,
    direction: ["incoming", "outgoing", "direct"].includes(params.get("direction") ?? "")
      ? params.get("direction")!
      : "all",
    q: (params.get("q") ?? "").slice(0, 256),
    counterparty: ["imbc", "manufacturer", "operator"].includes(params.get("counterparty") ?? "")
      ? params.get("counterparty")!
      : "",
    // A-38: an old link with the retired third state means «Ожидает ответа».
    status: [...new Set(params
      .getAll("status")
      .map((s) => (s === "closed_without_reply" ? "open" : s))
      .filter((s) => s === "open" || s === "received_reply"))],
    author: params.getAll("author").slice(0, 50),
    type: params.getAll("type").filter((s) => s === "operators" || s === "manufacturers" || s === "diligence"),
    anonymous: params.get("anonymous") === "true",
    from: /^\d{4}-\d\d-\d\d$/.test(params.get("from") ?? "") ? params.get("from")! : "",
    to: /^\d{4}-\d\d-\d\d$/.test(params.get("to") ?? "") ? params.get("to")! : "",
    sort: params.get("sort") === "subject" ? "subject" : (columns.find((c) => c === params.get("sort")) ?? "date"),
    order: params.get("order") === "asc" ? "asc" : "desc",
    limit: Math.max(1, boundedInt(params.get("limit"), 10, 100)),
    offset: boundedInt(params.get("offset"), 0, 2_000_000),
  };
}
export function InboxPage({
  audience,
  initialKind = "imbc",
}: {
  audience: InboxRole;
  initialKind?: "imbc" | "manufacturer";
}) {
  const me = useMe(),
    [entry] = useSearchParams(),
    t = useTranslations("portalInquiries");
  if (!me.data && me.isPending) return <p role="status">{t("loading")}</p>;
  // P1-02 (owner's decision 05.12.2026, instead of IMBC-18 read-only mailbox of 01.12.2026): the IMBC General Director
  // has no requests register and no correspondence; a direct address shows «unavailable», the server answers 403 (GEN-08).
  if (!allowed(me.data) || me.data?.user.role !== audience || me.isError)
    return <p role="alert">{t("unavailable")}</p>;
  const identity = catalogDownloadContext(me.data.user);
  return (
    <Mailbox
      key={[identity, initialKind, uuid(entry.get("profile")), entry.get("section")].join(":")}
      identity={identity}
      role={audience}
      readOnly={false}
      initialKind={initialKind}
    />
  );
}
function Mailbox({
  role,
  identity,
  readOnly,
  initialKind,
}: {
  role: InboxRole;
  identity: string;
  /** IMBC-18: the director's view of the SME mailbox — no writes, no personal read marks. */
  readOnly: boolean;
  initialKind: "imbc" | "manufacturer";
}) {
  const t = useTranslations("portalInquiries"),
    fmt = usePortalFormat(),
    small = useSmallScreen(),
    cache = useQueryClient(),
    location = useLocation(),
    [params, setParams] = useSearchParams(),
    [instance] = useState(() => crypto.randomUUID());
  const [lifetime] = useState(() => new InquiryLifetime());
  useLayoutEffect(() => lifetime.enter(), [lifetime]);
  const client = useMemo(
    () => transport(cache, identity, lifetime.signal, lifetime.active),
    [cache, identity, lifetime],
  );
  const key = identity + ":" + instance,
    base = ["portal-inboxes", key] as const,
    profile = uuid(params.get("profile")),
    selected = uuid(params.get("inquiry"));
  const [create, setCreate] = useState<"imbc" | "manufacturer" | null>(() =>
    !selected && !small && role === "operator" ? (params.get("compose") === "imbc" ? "imbc" : profile ? initialKind : null) : null,
  );
  useEffect(() => { if (!params.has("compose")) return; const p=new URLSearchParams(params); p.delete("compose"); setParams(p,{replace:true,state:location.state}); },[params,setParams,location.state]);
  const [error, setError] = useState(""),
    [blocked, setBlocked] = useState(false),
    [bulkBusy, setBulkBusy] = useState(false),
    bulkLock = useRef(false),
    locks = useRef(new Set<string>());
  const f = filtersAt(params),
    [delayedQ, setDelayedQ] = useState(f.q);
  useEffect(() => {
    const timer = setTimeout(() => setDelayedQ(f.q), 250);
    return () => clearTimeout(timer);
  }, [f.q]);
  const qs = query({ ...f, q: delayedQ }),
    refresh = useRefreshOrigin();
  const list = useQuery({
    queryKey: [...base, f.direction, qs],
    queryFn: ({ signal }) => client.list(qs, signal, refresh.passive.current),
    enabled: !blocked,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    // Owner's remarks 03.12.2026: a new filter or page keeps the shown rows of the same inbox until the answer.
    // A-28 (pack 2, SYS-07): a new direction tab does not — «Исходящие (0)» never shows the rows of «Все»; the tab
    // shows its cached rows or the skeleton, and its counters, rows and pagination come from one answer.
    placeholderData: keepPreviousWithin([...base, f.direction]),
  });
  const terminal = blocked || refused(list.error);
  // Counts cover the entire inbox, including other pages and filters. A new incoming request
  // can reach this 15-second poll before the personal bell's 30-second poll.
  const previousIncoming = useRef<number | null>(null);
  useEffect(() => {
    if (terminal || list.isError || list.isPlaceholderData || !list.data) return;
    const count = list.data.tabs.incoming;
    if (previousIncoming.current !== null && count > previousIncoming.current)
      void cache.refetchQueries({ queryKey: noticeFeedKey(identity), type: "active" }, { cancelRefetch: false });
    previousIncoming.current = count;
  }, [cache, identity, terminal, list.data, list.isError, list.isPlaceholderData]);
  useEffect(() => {
    if (readOnly) return;
    if (list.data && !list.isError && !terminal)
      cache.setQueryData(inquiryNavKey(identity), list.data.unreadRepliedCount);
    else if (terminal) cache.removeQueries({ queryKey: inquiryNavKey(identity), exact: true });
  }, [cache, identity, list.data, list.isError, terminal, readOnly]);
  useLiveRefresh(!terminal, REQUEST_REFRESH_MS, () =>
    refresh.run(() => list.refetch({ cancelRefetch: false, throwOnError: true })),
  );
  function update(next: FilterModel) {
    const p = new URLSearchParams(params);
    for (const k of Object.keys(defaults)) p.delete(k);
    const def = new URLSearchParams(query(defaults));
    for (const [k, v] of new URLSearchParams(query(next))) if (v !== def.get(k)) p.append(k, v);
    setParams(p, { replace: next.q !== f.q, state: location.state });
  }
  function select(id: string | null) {
    const p = new URLSearchParams(params);
    if (id) p.set("inquiry", id);
    else p.delete("inquiry");
    setParams(p, { replace: !id, state: location.state });
  }
  const saved = (d: PortalInquiryDetail) => {
    cache.setQueryData(["portal-inquiry", key, d.thread.id], d);
    void cache.invalidateQueries({ queryKey: base });
  };
  const fail = (e: unknown) => {
    if (refused(e)) {
      setBlocked(true);
      return;
    }
    setError(e instanceof ApiError && e.status === 409 ? "readConflict" : "writeError");
  };
  async function mark(row: PortalInquiryRow, value: boolean) {
    if (readOnly || locks.current.has(row.id) || terminal) return false;
    locks.current.add(row.id);
    setError("");
    try {
      const receipt = await client.read(row, value);
      if (receipt.version !== row.version || receipt.isRead !== value) throw Error("Unexpected read receipt");
      cache.setQueryData<PortalInquiryDetail>(["portal-inquiry", key, row.id], (d) =>
        d && d.thread.version === row.version ? { ...d, thread: { ...d.thread, isRead: value } } : d,
      );
      void cache.invalidateQueries({ queryKey: base });
      return true;
    } catch (e) {
      fail(e);
      if (e instanceof ApiError && e.status === 409 && !refused(e)) {
        void cache.invalidateQueries({ queryKey: ["portal-inquiry", key, row.id] });
        void cache.invalidateQueries({ queryKey: base });
      }
      return false;
    } finally {
      locks.current.delete(row.id);
    }
  }
  async function bulk() {
    const snapshot = list.data;
    if (!snapshot || !snapshot.unreadCount || bulkLock.current || terminal) return;
    bulkLock.current = true;
    setBulkBusy(true);
    setError("");
    try {
      await client.bulk(snapshot.asOf);
      await cache.invalidateQueries({ queryKey: base });
    } catch (e) {
      fail(e);
    } finally {
      bulkLock.current = false;
      setBulkBusy(false);
    }
  }
  if (terminal) return <p role="alert">{t("unavailable")}</p>;
  const l = list.data;
  const expert = role === "expert";
  const metrics = [
    ["all", "totalKpi", "list-checks", "neutral", !f.status.length && !f.anonymous],
    ["waiting", "waitingKpi", "clock", "warning", f.status.length === 1 && f.status[0] === "open"],
    ["replied", "newAnswer", "check-circle", "success", f.status.length === 1 && f.status[0] === "received_reply"],
    ["private", "privateKpi", "shield-check", "info", f.anonymous],
  ] as const;
  return (
    <section
      data-screen={role === "manufacturer" ? "MFR-03" : role === "expert" ? "SME-07" : "OP-05"}
      data-manufacturer-screen={role === "manufacturer" ? "requests" : undefined}
      data-inbox-role={role}
      data-read-only={readOnly ? "" : undefined}
      className="space-y-5"
    >
      <PortalPageTitle
        title={t("title")}
        subtitle={expert ? undefined : t("subtitle")}
        actions={
          readOnly ? (
            <Badge label={t("sme.viewOnly")} tone="neutral" />
          ) : role === "operator" && !small ? (
            <>
              <Button
                label={t("newImbc")}
                icon="plus"
                data-fa="request-new"
                data-fv="imbc"
                onClick={() => setCreate("imbc")}
              />
              <Button
                label={t("newManufacturer")}
                primary
                icon="plus"
                data-fa="request-new"
                data-fv="manufacturer"
                onClick={() => setCreate("manufacturer")}
              />
            </>
          ) : role === "manufacturer" || (role === "expert" && !small) ? (
            <Button
              primary
              icon="plus"
              label={t(role === "expert" ? "staffNew" : "newImbc")}
              data-fa={role === "expert" ? "sme-new-thread" : "manufacturer-request-new"}
              onClick={() => setCreate("imbc")}
            />
          ) : undefined
        }
      />
      {!expert ? <div className="requests-kpis">
        {metrics.map(([k, label, icon, tone, active]) => (
          <button
            type="button"
            key={k}
            className="requests-kpi"
            data-tone={tone}
            data-active={active}
            aria-pressed={active}
            data-fa="request-kpi"
            data-fv={k}
            onClick={() =>
              update({
                ...f,
                ...(k === "all"
                  ? { status: [], anonymous: false }
                  : k === "private"
                    ? { anonymous: !f.anonymous }
                    : { status: [k === "waiting" ? "open" : "received_reply"] }),
                offset: 0,
              })
            }
          >
            <span className="requests-kpi-label">
              {t(label)}
              <span className="requests-kpi-icon">
                <Icon name={icon} />
              </span>
            </span>
            <strong>{l ? fmt.number(l.kpis[k]) : "—"}</strong>
          </button>
        ))}
      </div> : null}
      <div className={expert ? undefined : "requests-tabbar"}>
        <Tabs
          scope="requests"
          current={f.direction}
          items={(role === "expert"
            ? (["all", "incoming", "direct", "outgoing"] as const)
            : (["all", "incoming", "outgoing"] as const)
          ).map((k) => [
            k,
            t(
              k === "all"
                ? "tabAll"
                : k === "incoming"
                  ? expert ? "sme.tabIncoming" : "tabIncoming"
                  : k === "direct"
                    ? "sme.tabDirect"
                    : "tabOutgoing",
              {
                count: l ? fmt.number(l.tabs[k] ?? 0) : "—",
              },
            ),
          ])}
          onChange={(direction) => update({ ...f, direction, offset: 0 })}
        />
        {!small && !expert ? (
          <button
            type="button"
            className="requests-read-all section-nav-btn"
            data-fa="requests-read-all"
            disabled={!l?.unreadCount || bulkBusy}
            onClick={() => void bulk()}
          >
            <Icon name="checks" />
            <span>{t("readAll")}</span>
          </button>
        ) : null}
      </div>
      {expert ? (
        <ExpertInquiryFilters value={f} onChange={update} />
      ) : (
        <InquiryFilters value={f} onChange={update} authors={l?.authors ?? []} isOperator={role === "operator"} />
      )}
      {error ? <p role="alert">{t(error)}</p> : null}
      {list.isError ? <ErrorState title={t("loadError")} onRetry={() => void list.refetch()} /> : null}
      {l && expert ? (
        <ExpertInquiryRows
          list={l}
          f={f}
          change={update}
          open={select}
          mark={(r, v) => void mark(r, v)}
          reset={() => update({ ...defaults, direction: f.direction, sort: f.sort, order: f.order })}
          small={small}
          readOnly={readOnly}
        />
      ) : l ? (
        <Refreshing busy={list.isPlaceholderData} dim>
        <InquiryRows
          list={l}
          f={f}
          change={update}
          open={select}
          mark={(r, v) => void mark(r, v)}
          reset={() => update({ ...defaults, direction: f.direction })}
          small={small}
          isOperator={role === "operator"}
          isExpert={role === "expert"}
        />
        </Refreshing>
      ) : !list.isError ? (
        <div aria-busy="true" role="status" aria-label={t("loading")}>
          {small ? <SkeletonCards /> : <SkeletonTable />}
        </div>
      ) : null}
      {profile && location.state?.from === "/companies/" + profile ? (
        <nav className="flex flex-wrap gap-3 text-xs text-slate-500">
          <Link className="hover:underline" to={"/companies/" + profile}>
            {t("profile")}
          </Link>
        </nav>
      ) : null}
      {selected ? (
        <Thread
          key={selected}
          id={selected}
          role={role}
          sessionKey={key}
          client={client}
          small={small}
          onClose={() => select(null)}
          mark={mark}
          onSaved={saved}
          onRefused={fail}
          diligence={!!l?.items.find((r) => r.id === selected)?.diligence}
          readOnly={readOnly}
        />
      ) : null}
      {!selected && create && !readOnly && (role === "manufacturer" || (role === "expert" && !small)) && (
        <RoleCompose
          role={role}
          identity={identity}
          client={client}
          onClose={() => setCreate(null)}
          onRefused={fail}
          onSaved={(d) => {
            // A-24: as for the operator (`submitRequest`): the form closes, the «Outgoing» list shows the new row and a
            // toast confirms it; the author's own thread is not opened with a reply form.
            saved(d);
            setCreate(null);
            update({ ...f, direction: "outgoing", offset: 0 });
            toast(t("sent"), { open: () => select(d.thread.id), openLabel: t("openAction") });
          }}
        />
      )}
      {create && role === "operator" && !small ? (
        <Compose
          kind={create}
          initialProfile={profile}
          initialSection={params.get("section")}
          identity={identity}
          client={client}
          onClose={() => setCreate(null)}
          onSaved={(d) => {
            // `submitRequest`: шторка закрывается, включается вкладка «Исходящие», тост «Запрос отправлен».
            saved(d);
            setCreate(null);
            update({ ...f, direction: "outgoing", offset: 0 });
            toast(t("sent"), {
              open: () =>
                setParams(
                  (current) => {
                    const p = new URLSearchParams(current);
                    p.set("inquiry", d.thread.id);
                    return p;
                  },
                  { state: location.state },
                ),
              openLabel: t("openAction"),
            });
          }}
          onRefused={fail}
        />
      ) : null}
    </section>
  );
}
