import { Field } from "@/portal/ui/field";
import { Textarea } from "@/components/ui/textarea";
import {
  smeTaskKindSchema,
  smeTaskTabSchema,
  type SmeTaskItem,
  type SmeTaskKind,
  type SmeTaskPage,
} from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { keepPreviousWithin } from "@/lib/keep-previous";
import { MobileCardSkeleton } from "@/portal/ui/mobile-cards";
import { Refreshing } from "@/portal/ui/refreshing";
import { SkeletonTable } from "@/portal/ui/skeleton";
import { useState, useRef, useLayoutEffect } from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import type { Me } from "@/lib/session";
import { useFormat } from "@/i18n/format";
import { PageTitle } from "@/components/app/page-title";
import { Button, buttonClass } from "@/portal/ui/button";
import { Choice } from "@/portal/ui/choice";
import { FilterChoice } from "@/portal/ui/filter-choice";
import { Property } from "@/portal/ui/property";
import { PortalPageTitle as PortalTitle } from "@/portal/ui/page-title";
import { DataTable, SortGlyph } from "@/portal/ui/data-table";
import { EmptyState } from "@/portal/ui/empty-state";
import { SearchInput } from "@/portal/ui/search-input";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { Tabs } from "@/portal/ui/tabs";
import { ErrorState } from "@/portal/ui/error-state";
import { Panel } from "@/portal/ui/panel";
import { Icon } from "@/portal/ui/icon";
import { CatalogVisibilityNotice } from "@/features/diligence/visibility";
import { AdminUserTabs } from "@/features/admin-users/tabs";
import { Pagination } from "@/portal/ui/pagination";
import { RowMenu } from "@/portal/ui/row-menu";
import { SMALL_SCREEN_QUERY, useSmallScreen } from "@/portal/ui/use-small-screen";
import { WORKFLOW_REFRESH_MS } from "@/lib/live-refresh";
import { busyRetryDelay, retryBusyRead, type SmeClient, useSmeClient } from "./client";
import { entry } from "./entry";
import { Primary, StateMark, TypeMark } from "./presentation";
export function TaskDrawer({
  client,
  kind,
  id,
  owners,
  small,
  close,
  change,
  busy,
}: {
  client: SmeClient;
  kind: SmeTaskKind;
  id: string;
  owners: SmeTaskPage["owners"];
  small: boolean;
  close: () => void;
  busy: boolean;
  change: (
    r: SmeTaskItem,
    action: "assign" | "release" | "survey-result" | "claim",
    extra?: Record<string, string>,
  ) => Promise<void>;
}) {
  const t = useTranslations("smeTasks"),
    common = useTranslations("common"),
    review = useTranslations("reviewWorkflow"),
    survey = useTranslations("siteSurvey"),
    cooperation = useTranslations("operatorCooperation"),
    location = useLocation(),
    f = useFormat(),
    [choice, setChoice] = useState(""),
    [note, setNote] = useState("");
  const q = useQuery({
    queryKey: [...client.key, "detail", kind, id],
    queryFn: ({ signal }) => client.detail(kind, id, signal),
    gcTime: 0,
    refetchInterval: WORKFLOW_REFRESH_MS,
    retry: retryBusyRead,
    retryDelay: busyRetryDelay,
  });
  const data = q.isError ? undefined : q.data,
    r = data?.task;
  const own = r?.owner?.id === client.id;
  // task-views.js `details`: «Кто назначил» и «Комментарий» — из последнего назначения или взятия задачи.
  const latest = data?.history.find((e) => e.action === "assign" || e.action === "claim"),
    ui = useTranslations("portal.ui");
  const origin = {from: location.pathname + location.search};
  const props = r
    ? [
        [t("bin"), r.bin],
        [t("type"), t(r.kind)],
        [t("status"), t(r.status === "free" ? "unassigned" : r.status)],
        [t("owner"), r.owner ? r.owner.name || t("unknown") : t("noOwner")],
        [t("created"), f.dateTime(r.createdAt)],
        [t("assignedBy"), r.owner && latest ? (latest.action === "claim" ? t("self") : latest.actor?.name || t("unknown")) : null],
        [t("comment"), r.owner && latest?.action === "assign" ? latest.comment : null],
      ]
    : [];
  return (
    <Panel
      open
      title={r?.company ?? t("details")}
      kind="task-details"
      icon="list-checks"
      eyebrow={r ? taskNumber(r.id) : undefined}
      onClose={close}
      dirty={!small && (!!note || !!choice)}
      footer={
        <>
          <Button label={ui("close")} data-fa="close-panel" />
          {client.manager && r && !small && !r.closedAt ? (
            <Button form="task-assignment-form" type="submit" primary disabled={busy || !choice} label={t(r.owner ? "reassign" : "assign")} />
          ) : null}
          {r &&
          (!small || r.kind === "initial_profile" || r.kind === "profile_changes" || r.kind === "site_inspection" || r.kind === "agar_assessment") &&
          !client.manager &&
          own &&
          !r.closedAt ? (
            <Link className={buttonClass({ primary: true })} state={origin} to={entry(r)}>
              {t("open")}
            </Link>
          ) : r && observable(r, client.id, client.manager) ? (
            // REV-02, REV-03: чужая или закрытая проверка анкеты — любому SME только на просмотр.
            <Link className={buttonClass({})} state={origin} to={observe(r)}>
              {t("view")}
            </Link>
          ) : null}
        </>
      }
    >
      {q.isError ? (
        <ErrorState title={common("error")} onRetry={() => void q.refetch()} />
      ) : !data || !r ? (
        <p role="status">{common("loading")}</p>
      ) : (
        <>
          <div className="task-properties">
            {props
              .filter(([, v]) => v)
              .map(([key, v]) => (
                <Property key={key} label={key!}>
                  {v}
                </Property>
              ))}
          </div>
          {/* История назначений (REV-01, аудит) — вне макета; компактный блок под свойствами. */}
          <section className="task-history">
            <h3 className="task-history-title">{t("history")}</h3>
            {data.history.length ? (
              <ul className="sme-list">
                {data.history.map((e) => (
                  <li key={e.revision}>
                    <div className="sme-cell">
                      <strong>
                        {t(
                          (
                            {
                              claim: "claimed",
                              assign: "assigned",
                              release: "released",
                              complete: "completed",
                            } as const
                          )[e.action],
                        )}
                      </strong>
                      <small>
                        {f.dateTime(e.at)} · {e.actor?.name || t("unknown")}
                        {e.owner ? " → " + (e.owner.name || t("unknown")) : ""}
                      </small>
                      {e.comment ? <p>{e.comment}</p> : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="sme-empty">{t("lead.noItems")}</p>
            )}
          </section>
          {!small && !r.closedAt ? (
            client.manager ? (
              <form
                id="task-assignment-form" className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  // REV-01: комментарий руководителя необязателен.
                  if (choice && !busy)
                    void change(r, "assign", { expertId: choice, ...(note.trim() ? { comment: note.trim() } : {}) }).then(() => {
                      setChoice("");
                      setNote("");
                    });
                }}
              >
                <fieldset disabled={busy} className="space-y-2">
                  <legend className="text-sm font-medium">{t("newOwner")}</legend>
                  {owners
                    .filter((u) => u.id !== r.owner?.id)
                    .map((u) => (
                      <label key={u.id} className="task-assignee">
                        <input
                          required
                          type="radio"
                          name="assignee"
                          value={u.id}
                          checked={choice === u.id}
                          onChange={() => setChoice(u.id)}
                        />
                        <span>{u.name || t("unknown")}</span>
                      </label>
                    ))}
                </fieldset>
                <Field id="task-assignment-comment" label={t("comment")}>
                  <Textarea id="task-assignment-comment" rows={3} maxLength={2000} disabled={busy} value={note} onChange={(e) => setNote(e.target.value)} />
                </Field>
              </form>
            ) : own ? (
              <>
                <Button small onClick={() => void change(r, "release")} label={t("release")} />
                {r.kind === "site_inspection" ? (
                  <section className="task-survey-result">
                    <h3>{t("record")}</h3>
                    {data.surveyResults.length ? (
                      <>
                        <Choice
                          id="task-survey-result"
                          ariaLabel={t("selectResult")}
                          placeholder={t("selectResult")}
                          value={choice}
                          options={data.surveyResults.map((s) => ({
                            value: s.id,
                            label: f.dateNumeric(s.visitOn) + " · " + t(s.result),
                          }))}
                          onChange={setChoice}
                        />
                        <Button
                          small
                          primary
                          disabled={!choice || busy}
                          label={t("linkResult")}
                          onClick={() => void change(r, "survey-result", { resultId: choice })}
                        />
                      </>
                    ) : (
                      <p>{t("noResults")}</p>
                    )}
                  </section>
                ) : null}
              </>
            ) : !r.owner ? (
              <Button small disabled={busy} label={t("claim")} onClick={() => void change(r, "claim")} />
            ) : null
          ) : null}
          {client.canReadRecords && (r.kind === "initial_profile" || r.kind === "profile_changes") ? (
            <CatalogVisibilityNotice profileId={r.profileId} refreshKey={r.closedAt} />
          ) : null}
          {!client.manager ? (
            <div className="task-links">
              <Link className="sme-link" state={origin} to={"/companies/" + r.profileId}>{t("viewCompany")}</Link>
              {[
                ...(client.canReadRecords ? [
                  ["due-diligence", review("openDiligence")], ["site-surveys", survey("openSurveys")],
                  // P1-05 (05.12.2026): operator visits are visible to the operator's own organisation only.
                ] : []),
                ...(client.canReadCooperation ? [["operator-cooperation", cooperation("title")]] : []),
              ].map(([segment,label]) => <Link className="sme-link" key={segment} state={origin}
                to={`/imbc/profiles/${r.profileId}/${segment}`}>{label}</Link>)}
            </div>
          ) : null}
        </>
      )}
    </Panel>
  );
}
/** Чужая (взятая другим SME) или закрытая проверка анкеты: открывается только на просмотр (REV-02, REV-03). */
const observable = (r: SmeTaskItem, me: string, manager: boolean) =>
  !manager && (r.kind === "initial_profile" || r.kind === "profile_changes") &&
  (r.closedAt !== null || (r.owner !== null && r.owner.id !== me));
const observe = (r: SmeTaskItem) => `/reviews/assignments/${r.id}?view=1`;
type QueueDraft = { kind: string; owner: string; sort: string };
/** Short task number of the prototype (`TASK-0101`): the tail of the task id, which the server search matches. */
const taskNumber = (id: string) => "TASK-" + id.slice(-6).toUpperCase();
export function QueueWorkspace({ me, manager }: { me: Me; manager: boolean }) {
  const client = useSmeClient(me, manager),
    cache = useQueryClient(),
    small = useSmallScreen(),
    f = useFormat(),
    common = useTranslations("common"),
    t = useTranslations("smeTasks"),
    users = useTranslations("adminUsers"),
    locale = useLocale(),
    [p, set] = useSearchParams(),
    navigate = useNavigate(),
    [busy, setBusy] = useState(false),
    [failure, fail] = useState(false),
    [draft, setDraft] = useState<QueueDraft | null>(null);
  const mapped = smeTaskTabSchema.safeParse(p.get("tab")),
    tab = mapped.success ? mapped.data : "all",
    kind = smeTaskKindSchema.safeParse(p.get("kind")),
    size = [10, 20, 50, 100].includes(Number(p.get("size"))) ? Number(p.get("size")) : 20,
    offset = Math.max(0, Math.min(10000000, Math.floor((Number(p.get("offset")) || 0) / size) * size)),
    query = new URLSearchParams({ tab, limit: String(size), offset: String(offset) });
  for (const k of ["q", "owner"] as const) {
    // SME-TASKS: «TASK-…» is a display prefix over the task id; the server searches the id itself.
    const v = k === "q" ? p.get(k)?.trim().replace(/^task-/i, "") : p.get(k);
    if (v) query.set(k, v.slice(0, 160));
  }
  if (kind.success) query.set("kind", kind.data);
  if (p.get("sort") === "oldest" || p.get("sort") === "company") query.set("sort", p.get("sort")!);
  const paramString = query.toString(),
    q = useQuery({
      queryKey: [...client.key, "list", tab, paramString],
      queryFn: ({ signal }) => client.list(paramString, signal),
      gcTime: 0,
      // Owner's remarks 03.12.2026: a new filter or page keeps the shown tasks of the same expert until the answer.
      // A-28 (pack 2, SYS-07): a new tab does not — «Мои задачи 0» never shows the rows of «Все»; skeleton until its answer.
      placeholderData: keepPreviousWithin([...client.key, "list", tab]),
      retry: retryBusyRead,
      retryDelay: busyRetryDelay,
      refetchInterval: WORKFLOW_REFRESH_MS,
    });
  const page = q.isError ? undefined : q.data;
  const latestSearch = useRef(p);
  useLayoutEffect(() => {
    latestSearch.current = p;
  }, [p]);
  const changeParams = (patch: Record<string, string | null>, reset = true) => {
    const n = new URLSearchParams(latestSearch.current);
    if (reset) n.delete("offset");
    Object.entries(patch).forEach(([k, v]) => {
      if (v) n.set(k, v);
      else n.delete(k);
    });
    latestSearch.current = n;
    set(n);
  };
  const details = (r: SmeTaskItem) => changeParams({ task: r.id, source: r.kind }, false);
  async function change(
    r: SmeTaskItem,
    action: "claim" | "release" | "assign" | "survey-result",
    extra?: Record<string, string>,
  ) {
    if (busy || window.matchMedia(SMALL_SCREEN_QUERY).matches) return;
    setBusy(true);
    fail(false);
    try {
      const next = await client.change(r, action, extra);
      cache.setQueryData([...client.key, "detail", r.kind, r.id], next);
    } catch {
      fail(true);
    } finally {
      await cache.invalidateQueries({ queryKey: client.key });
      setBusy(false);
    }
  }
  const mappedSource = smeTaskKindSchema.safeParse(p.get("source")),
    id = p.get("task"),
    title = manager ? t("management") : t("queue");
  const actions = (r: SmeTaskItem) => {
    const own = r.owner?.id === client.id,
      menu = [{ id: "task-details", label: t("details"), icon: "eye", onSelect: () => details(r) }];
    if (!small && observable(r, client.id, manager))
      menu.push({
        id: "task-view",
        label: t("view"),
        icon: "eye",
        onSelect: () => {
          void navigate(observe(r), { state: { from: "/reviews?" + p } });
        },
      });
    if (!small && !r.closedAt) {
      if (manager)
        menu.push({
          id: "task-assign",
          label: t(r.owner ? "reassign" : "assign"),
          icon: "user-plus",
          onSelect: () => details(r),
        });
      else if (own) {
        menu.push({
          id: "task-open",
          label: t("open"),
          icon: "arrow-right",
          onSelect: () => {
            void navigate(entry(r), { state: { from: "/reviews?" + p } });
          },
        });
        menu.push({
          id: "task-release",
          label: t("release"),
          icon: "arrow-bend-up-left",
          onSelect: () => {
            void change(r, "release");
          },
        });
      } else if (!r.owner)
        menu.push({
          id: "task-claim",
          label: t("claim"),
          icon: "hand",
          onSelect: () => {
            void change(r, "claim");
          },
        });
    }
    return (
      <>
        <Primary
          row={r}
          own={client.id}
          small={small}
          manager={manager}
          disabled={busy}
          claim={() => void change(r, "claim")}
          details={() => details(r)}
        />
        <RowMenu fa="task-menu" fv={r.id} name={r.company} items={menu} />
      </>
    );
  };
  // Третья строка прототипа (`task-views.js` `summary`): правки — «Изменено разделов: N», обследование — адрес
  // площадки, AGAR — продукция; нет данных — тип задачи.
  const summary = (r: SmeTaskItem) => {
    const s = r.summary;
    if (r.kind === "initial_profile") return t("initialSummary");
    if (r.kind === "due_diligence") return t("ddSummary");
    if (r.kind === "profile_changes" && s?.changedSections != null) return t("changed", { n: f.number(s.changedSections) });
    if (r.kind === "site_inspection" && s?.site) return s.site;
    if (r.kind === "agar_assessment" && s?.product) {
      const name = locale === "en" ? (s.product.nameEn ?? s.product.nameRu) : (s.product.nameRu ?? s.product.nameEn);
      if (name) return name;
    }
    return t(r.kind);
  };
  const name = (r: SmeTaskItem) => (
    <div className="task-subject">
      <button type="button" className="sme-link" onClick={() => details(r)}>
        {r.company}
      </button>
      <small className="tabular-nums">
        {r.bin ? t("bin") + " " + r.bin + ", " : ""}
        <span title={r.id}>{taskNumber(r.id)}</span>
      </small>
      <span data-task-summary="">{summary(r)}</span>
    </div>
  );
  const owner = (r: SmeTaskItem) =>
    r.owner ? (
      <div className="task-owner">
        <span>{r.owner.name || t("unknown")}</span>
        <StateMark row={r} />
      </div>
    ) : (
      <StateMark row={r} />
    );
  const tabs = manager ? ["all", "free", "in_progress", "done"] : ["all", "mine", "free", "done"],
    footer = page ? (
      <Pagination
        scope="taskQueue"
        page={offset / size + 1}
        pageSize={size}
        total={page.total}
        onPageSize={(n) => changeParams({ size: String(n), offset: null })}
        onPage={(n) => changeParams({ offset: String((n - 1) * size) }, false)}
      />
    ) : null;
  if (page && page.total <= offset && offset > 0) {
    const n = new URLSearchParams(p),
      last = Math.max(0, Math.floor((page.total - 1) / size) * size);
    if (last) n.set("offset", String(last));
    else n.delete("offset");
    return <Navigate replace to={{ search: n.toString() }} />;
  }
  return (
    <section className="space-y-5 task-workspace" data-screen={manager ? "ADM-TASKS" : "SME-TASKS"}>
      <PageTitle title={title} />
      {manager ? (
        <>
          {/* ADM-02 в прототипе: «Пользователи», полоса вкладок и подзаголовок «Назначение задач». */}
          <PortalTitle title={users("title")} />
          <AdminUserTabs current="assignment" />
          <h2 className="section-title">{users("assignment")}</h2>
        </>
      ) : (
        <PortalTitle title={title} />
      )}
      {manager && page ? (
        <>
          <section aria-label={t("workload")}>
            <h2 className="section-title task-section-heading">{t("workload")}</h2>
            <div className="sme-kpis">
              {[{ id: "free", name: t("free"), open: page.tabs.free }, ...(page.assignees ?? [])].map((p) => (
                <article className="kpi-card task-load" key={p.id}>
                  <span className="sme-kpi-head">{p.name ?? t("unknown")}<Icon name={p.id === "free" ? "tray" : "user-circle"} /></span>
                  <strong className="kpi-value tabular-nums">{f.number(p.open)}</strong>
                  <small>{t(p.id === "free" ? "available" : "in_progress")}</small>
                </article>
              ))}
            </div>
          </section>
          <h2 className="section-title">{t("registry")}</h2>
        </>
      ) : null}
      <Tabs
        className="task-tabs"
        scope={title}
        current={tab}
        items={tabs.map((k) => [k, t(k)])}
        counts={page ? Object.fromEntries(Object.entries(page.tabs).map(([k, v]) => [k, f.number(v)])) : undefined}
        onChange={(v) => changeParams({ tab: v, task: null, source: null })}
      />
      <MobileFilterDrawer
        scope="taskQueue"
        count={Number(!!p.get("kind")) + Number(!!p.get("owner"))}
        desktopPanelClass="filter-panel task-filters"
        search={<SearchInput value={p.get("q") ?? ""} placeholder={t("search")} onChange={(v) => changeParams({ q: v })} />}
        onOpen={() => setDraft({ kind: p.get("kind") ?? "", owner: p.get("owner") ?? "", sort: p.get("sort") ?? "newest" })}
        onApply={() => {
          if (draft) changeParams({ kind: draft.kind || null, owner: draft.owner || null, sort: draft.sort === "newest" ? null : draft.sort });
          setDraft(null);
        }}
        onCancel={() => setDraft(null)}
        onReset={() => setDraft((d) => (d ? { ...d, kind: "", owner: "" } : d))}
      >
        {(search) => {
          // task-views.js `toolbar`: on a phone the type, assignee and order are a draft inside «Фильтры».
          const v = draft ?? { kind: kind.success ? kind.data : "", owner: p.get("owner") ?? "", sort: p.get("sort") ?? "newest" };
          const set = (next: Partial<QueueDraft>) =>
            draft ? setDraft({ ...draft, ...next }) : changeParams(Object.fromEntries(Object.entries(next).map(([k, x]) => [k, x && x !== "newest" ? x : null])));
          return (
            <>
              {search}
              <FilterChoice
                id="task-type"
                label={t("type")}
                value={v.kind}
                options={[
                  { value: "", label: t("all") },
                  ...smeTaskKindSchema.options.map((k) => ({ value: k, label: t(k) })),
                ]}
                onChange={(x) => set({ kind: x })}
              />
              <FilterChoice
                id="task-owner"
                label={t("owner")}
                value={v.owner}
                options={[
                  { value: "", label: t("all") },
                  { value: "free", label: t("noOwner") },
                  ...(page?.owners ?? []).map((o) => ({ value: o.id, label: o.name || t("unknown") })),
                ]}
                onChange={(x) => set({ owner: x })}
              />
              {!draft && ["q", "kind", "owner"].some((k) => p.has(k)) ? (
                <Button
                  small
                  icon="x"
                  label={t("clear")}
                  onClick={() => changeParams({ q: null, kind: null, owner: null })}
                />
              ) : null}
              <span className="sme-sort">
                <Choice
                  id="task-sort"
                  ariaLabel={t("sort")}
                  iconSvg={<SortGlyph direction={v.sort === "oldest" ? "asc" : "desc"} />}
                  value={v.sort}
                  options={["newest", "oldest", "company"].map((o) => ({
                    value: o,
                    label: t(o === "company" ? "byName" : o),
                  }))}
                  onChange={(x) => set({ sort: x })}
                />
              </span>
            </>
          );
        }}
      </MobileFilterDrawer>
      {failure ? <p role="alert">{t("saveError")}</p> : null}
      <Refreshing busy={q.isPlaceholderData} dim>
      {q.isError ? (
        <ErrorState title={common("error")} onRetry={() => void q.refetch()} />
      ) : !page ? (
        small ? <MobileCardSkeleton cards={3} /> : <SkeletonTable rows={6} columns={5} />
      ) : page.items.length === 0 ? (
        <EmptyState icon="list-checks" title={t("empty")} />
      ) : small ? (
        <>
          <div className="mobile-card-list">
            {page.items.map((r) => (
              <article data-task-id={r.id} key={r.kind + r.id} className="mobile-row-card card task-card">
                <header>
                  {name(r)}
                  <RowMenu
                    fa="task-menu"
                    fv={r.id}
                    name={r.company}
                    items={[{ id: "task-details", label: t("details"), icon: "eye", onSelect: () => details(r) }]}
                  />
                </header>
                <div className="task-card-meta">
                  <TypeMark row={r} />
                  <time>{f.dateNumeric(r.createdAt)}</time>
                </div>
                {owner(r)}
              </article>
            ))}
          </div>
          {footer}
        </>
      ) : (
        <DataTable
          rows={page.items}
          rowKey={(r) => r.kind + r.id}
          empty={t("empty")}
          footer={footer}
          columnWidths={[30, 16, 17, 10, 27]}
          columns={[
            { id: "company", header: t("company"), cell: name },
            { id: "type", header: t("typeHead"), cell: (r) => <TypeMark row={r} /> },
            { id: "owner", header: t("owner"), cell: owner },
            {
              id: "date",
              header: t("date"),
              cell: (r) => <time className="tabular-nums">{f.dateNumeric(r.createdAt)}</time>,
            },
          ]}
          rowActions={(r) => (
            <div className="task-actions" data-task-id={r.id}>
              {actions(r)}
            </div>
          )}
        />
      )}
      </Refreshing>
      {id && mappedSource.success ? (
        <TaskDrawer
          key={id + mappedSource.data + small}
          client={client}
          id={id}
          kind={mappedSource.data}
          small={small}
          busy={busy}
          owners={page?.assignees ?? []}
          close={() => changeParams({ task: null, source: null }, false)}
          change={change}
        />
      ) : null}
    </section>
  );
}
