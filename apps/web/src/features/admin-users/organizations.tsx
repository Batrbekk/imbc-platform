// ADM-03, ADM-05: вкладка «Пользователи → Организации» по прототипу (`js/admin-access.js` organizations): заголовок
// с кнопками, четыре KPI, панель фильтров, таблица «Название / Тип / Основной оператор / Учётных записей / Доступ к API /
// ⋯» и шторки. Как в прототипе, в списке только операторы и наблюдатели: IMBC и производители — на вкладке
// «Учётные записи». «Удалить» в меню строки — как в прототипе, только на компьютере и без действующих учётных записей;
// удаление мягкое, ключи Pull API отзываются (ADM-03, DBML 28.11 `organizations`). Смены типа нет (вопрос владельцу).
import { adminOperatorAccessSchema, catalogDownloadContext, type AdminAccounts, type AdminOrganization } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { readCatalog } from "@/features/catalog-downloads/session-proof";
import { compareLabels, useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { meKey, useMe } from "@/lib/session";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { Choice } from "@/portal/ui/choice";
import { DataTable, SortGlyph } from "@/portal/ui/data-table";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { FilterChoice } from "@/portal/ui/filter-choice";
import { Icon } from "@/portal/ui/icon";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Pagination } from "@/portal/ui/pagination";
import { RowMenu, type RowMenuItem } from "@/portal/ui/row-menu";
import { SearchInput } from "@/portal/ui/search-input";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { ActionStatus } from "@/routes/app/action-status";
import { ADMIN_ACCOUNTS_KEY, AnnounceContext, useActionStatus } from "@/routes/app/admin-actions";

import { InviteForm } from "./invite";
import { OrganizationDelete, OrganizationPanel, OrganizationTypeBadge, type OrganizationPanelMode } from "./organization-detail";
import { AdminUserTabs } from "./tabs";

const listed = (org: AdminOrganization) => org.type === "operator" || org.type === "observer";
const sorts = ["name", "accounts"] as const;
type Sort = (typeof sorts)[number];
type Filters = { type: string; main: string; sort: Sort; page: number };

export function OrganizationsTab() {
  const t = useTranslations("adminOrganizations"),
    users = useTranslations("adminUsers"),
    a = useTranslations("adminAccounts"),
    common = useTranslations("common"),
    locale = useLocale(),
    fmt = useFormat(),
    mobile = useSmallScreen(),
    navigate = useNavigate(),
    client = useQueryClient(),
    me = useMe(),
    { status, announce, dismiss } = useActionStatus();
  const result = useQuery({
    queryKey: ADMIN_ACCOUNTS_KEY,
    queryFn: ({ signal }) => api<AdminAccounts>("/v1/admin/accounts", { signal }),
    retry: false,
  });
  // «Доступ к API» — число действующих ключей (тот же сеанс, что у «Системы и API»); без ответа колонка — «—».
  const authority = me.data ? { identity: catalogDownloadContext(me.data.user), proof: client.getQueryState(meKey)?.dataUpdateCount ?? 0 } : null;
  const access = useQuery({
    queryKey: ["catalog", authority?.identity, authority?.proof, "admin-operator-access"],
    enabled: !!authority,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) =>
      adminOperatorAccessSchema.parse(await readCatalog(client, authority!, "/v1/admin/portal/operator-access", signal)),
  });
  const keys = useMemo(() => new Map(access.data?.items.map((x) => [x.id, x.activeKeys])), [access.data]);
  const [q, search] = useState(""),
    [filters, setFilters] = useState<Filters>({ type: "", main: "", sort: "name", page: 1 }),
    [size, setSize] = useState(20),
    [panel, show] = useState<OrganizationPanelMode | null>(null),
    [inviting, invite] = useState<string | null>(null),
    [removing, remove] = useState<AdminOrganization | null>(null);
  const snapshot = useRef<Filters | null>(null);
  const all = useMemo(() => (result.data?.organizations ?? []).filter(listed), [result.data]);
  const list = useMemo(() => {
    const needle = q.trim().toLocaleLowerCase(locale),
      compare = compareLabels(locale);
    return all
      .filter(
        (org) =>
          (!filters.type || org.type === filters.type) &&
          (!filters.main || org.isMajorOperator === (filters.main === "yes")) &&
          (!needle || org.name.toLocaleLowerCase(locale).includes(needle)),
      )
      .sort((x, y) => (filters.sort === "accounts" ? y.accounts.length - x.accounts.length : 0) || compare(x.name, y.name) || x.id.localeCompare(y.id));
  }, [all, q, filters, locale]);
  const patch = (next: Partial<Filters>) => setFilters((old) => ({ ...old, page: 1, ...next }));
  const reset = () => {
    search("");
    setFilters({ type: "", main: "", sort: filters.sort, page: 1 });
  };
  const filtering = Boolean(q.trim() || filters.type || filters.main);
  const page = Math.min(filters.page, Math.max(1, Math.ceil(list.length / size)));
  const rows = list.slice((page - 1) * size, page * size);
  const operators = all.filter((org) => org.type === "operator");
  const activeAccounts = all.reduce((n, org) => n + org.accounts.filter((a) => a.state === "active").length, 0),
    allAccounts = all.reduce((n, org) => n + org.accounts.length, 0);
  const accessBadge = (org: AdminOrganization) => {
    if (org.type !== "operator") return "—";
    const n = keys.get(org.id);
    return n === undefined ? "—" : <Badge label={t(n ? "issued" : "notIssued")} tone={n ? "success" : "neutral"} />;
  };
  const menu = (org: AdminOrganization): RowMenuItem[] => [
    ...(mobile
      ? [{ id: "admin-org-detail", label: t("view"), icon: "info", onSelect: () => show({ kind: "view", org }) }]
      : [
          { id: "admin-org-edit", label: t("edit"), icon: "pencil-simple", onSelect: () => show({ kind: "edit", org }) },
          { id: "admin-org-invite", label: t("invite"), icon: "user-plus", onSelect: () => invite(org.id) },
        ]),
    ...(org.type === "operator"
      ? [{ id: "admin-org-api", label: t("goKeys"), icon: "key", onSelect: () => void navigate("/admin/system?org=" + org.id) }]
      : []),
    // Прототип `admin-org-menu`: «Удалить» — на компьютере и без действующих учётных записей (заблокированные не мешают).
    ...(!mobile && !org.isMajorOperator && org.accounts.every((account) => account.state === "blocked")
      ? [{ id: "admin-org-delete", label: t("delete"), icon: "trash", danger: true, onSelect: () => remove(org) }]
      : []),
  ];
  const kpi = (key: string, n: number, icon: string, caption?: string) => (
    <article key={key} className="admin-kpi kpi-card" data-organizations-kpi={key}>
      <div className="admin-kpi-label">
        <h2>{t(key)}</h2>
        <span>
          <Icon name={icon} />
        </span>
      </div>
      <strong className="kpi-value tabular-nums">{fmt.number(n)}</strong>
      {caption && <p className="admin-kpi-caption">{caption}</p>}
    </article>
  );
  const organizations = result.data?.organizations ?? [];
  const pagination = <Pagination scope="adminOrganizations" page={page} pageSize={size} total={list.length} onPage={(n) => patch({ page: n })} onPageSize={(n) => { setSize(n); patch({}); }} />;
  return (
    <AnnounceContext.Provider value={announce}>
    <section className="admin-page space-y-5" data-screen="ADM-02">
      <PageTitle title={users("organizations")} />
      <PortalPageTitle title={users("title")} />
      <AdminUserTabs current="organizations" />
      <ActionStatus status={status} onDismiss={dismiss} dismissLabel={a("dismiss")} />
      <header className="access-subhead">
        <div>
          <h2 className="section-title">{t("title")}</h2>
          <p className="section-subtitle">{t("subtitle")}</p>
        </div>
        <div className="admin-toolbar">
          {!mobile && result.isSuccess && (
            <>
              <Button primary icon="plus" label={t("add")} onClick={() => show({ kind: "create" })} />
              <Button icon="user-plus" label={t("invite")} onClick={() => invite("")} />
            </>
          )}
        </div>
      </header>
      {result.isError ? (
        <ErrorState title={common("error")} onRetry={() => void result.refetch()} />
      ) : !result.isSuccess ? (
        <p role="status">{common("loading")}</p>
      ) : (
        <div className="space-y-5" data-cabinet-result="admin-organizations">
          <div className="admin-kpis">
            {kpi("total", all.length, "buildings")}
            {kpi("operators", operators.length, "factory", t("mainCount", { n: fmt.number(operators.filter((o) => o.isMajorOperator).length) }))}
            {kpi("observers", all.length - operators.length, "eye")}
            {/* P2-18: KPI — активные учётные записи, колонка таблицы — все (приглашённые и заблокированные тоже), как в
                прототипе (`activeMembers` / `members`); подпись под числом сводит их на одной выборке. */}
            {kpi("activeAccounts", activeAccounts, "users", t("accountsTotal", { n: fmt.number(allAccounts) }))}
          </div>
          <MobileFilterDrawer
            scope="adminOrganizations"
            count={(filters.type ? 1 : 0) + (filters.main ? 1 : 0)}
            search={<SearchInput value={q} onChange={(v) => { search(v); patch({}); }} placeholder={t("search")} />}
            onOpen={() => {
              snapshot.current = filters;
            }}
            onApply={() => {
              snapshot.current = null;
            }}
            onCancel={() => {
              if (snapshot.current) setFilters(snapshot.current);
              snapshot.current = null;
            }}
            onReset={() => patch({ type: "", main: "" })}
          >
            {(searchControl) => (
              <div className="admin-toolbar">
                {searchControl}
                <FilterChoice
                  id="org-filter-type"
                  label={t("type")}
                  value={filters.type}
                  options={[{ value: "", label: t("all") }, ...(["operator", "observer"] as const).map((v) => ({ value: v, label: a(`typeValue.${v}`) }))]}
                  onChange={(v) => patch({ type: v })}
                />
                <FilterChoice
                  id="org-filter-main"
                  label={t("main")}
                  value={filters.main}
                  options={[{ value: "", label: t("all") }, { value: "yes", label: t("yes") }, { value: "no", label: t("no") }]}
                  onChange={(v) => patch({ main: v })}
                />
                {filtering && <Button small icon="x" label={t("reset")} onClick={reset} />}
                <div className="admin-toolbar-end">
                  <Choice
                    id="org-sort"
                    value={filters.sort}
                    options={sorts.map((value) => ({ value, label: t(value === "name" ? "sortName" : "sortAccounts") }))}
                    onChange={(v) => {
                      const next = sorts.find((s) => s === v);
                      if (next) patch({ sort: next });
                    }}
                    prefix={t("sort")}
                    ariaLabel={t("sort")}
                    iconSvg={<SortGlyph />}
                  />
                </div>
              </div>
            )}
          </MobileFilterDrawer>
          {rows.length === 0 ? (
            <div className="imbc-card">
              <EmptyState icon="buildings"
                title={t("empty")}
                subtitle={t("emptyHint")}
                // C-32 (SYS-05): on a computer the one reset is in the toolbar; a phone keeps it here (the toolbar is a drawer).
                action={filtering && mobile ? <Button small icon="x" label={t("reset")} onClick={reset} /> : undefined}
              />
            </div>
          ) : mobile ? (
            <>
              <MobileCardList label={t("title")}>
                {rows.map((org) => (
                  <MobileRowCard
                    key={org.id}
                    title={org.name}
                    open={{ fa: "admin-org-detail", fv: org.id, onClick: () => show({ kind: "view", org }) }}
                    badges={[<OrganizationTypeBadge key="type" type={org.type} />]}
                    menu={<RowMenu name={org.name} fa="admin-org-menu" fv={org.id} items={menu(org)} />}
                    fields={[
                      { label: t("main"), value: t(org.isMajorOperator ? "yes" : "no") },
                      { label: t("accountsCount"), value: fmt.number(org.accounts.length) },
                      ...(org.type === "operator" ? [{ label: t("api"), value: accessBadge(org) }] : []),
                    ]}
                  />
                ))}
              </MobileCardList>
              {pagination}
            </>
          ) : (
            <DataTable
              empty={t("empty")}
              rows={rows}
              rowKey={(org) => org.id}
              columnWidths={[24, 17, 16, 15, 16, 12]}
              footer={pagination}
              columns={[
                {
                  id: "name",
                  header: t("name"),
                  cell: (org) => (
                    <button
                      type="button"
                      className="font-medium text-primary hover:underline text-left"
                      data-fa="admin-org-detail"
                      data-fv={org.id}
                      onClick={() => show({ kind: "view", org })}
                    >
                      {org.name}
                    </button>
                  ),
                },
                { id: "type", header: t("type"), cell: (org) => <OrganizationTypeBadge type={org.type} /> },
                { id: "main", header: t("main"), cell: (org) => t(org.isMajorOperator ? "yes" : "no") },
                { id: "accounts", header: t("accountsCount"), cell: (org) => <span className="tabular-nums">{fmt.number(org.accounts.length)}</span> },
                { id: "api", header: t("api"), cell: accessBadge },
              ]}
              rowActions={(org) => <RowMenu name={org.name} fa="admin-org-menu" fv={org.id} items={menu(org)} />}
            />
          )}
        </div>
      )}
      {panel && (
        <OrganizationPanel
          key={panel.kind + (panel.kind === "create" ? "" : panel.org.id)}
          mode={panel}
          access={panel.kind === "create" ? undefined : accessBadge(panel.org)}
          close={() => show(null)}
          invite={(id) => invite(id)}
        />
      )}
      {removing && !mobile && <OrganizationDelete org={removing} close={() => remove(null)} />}
      {inviting !== null && !mobile && (
        <InviteForm organizations={organizations} organizationId={inviting || undefined} close={() => invite(null)} />
      )}
    </section>
    </AnnounceContext.Provider>
  );
}
