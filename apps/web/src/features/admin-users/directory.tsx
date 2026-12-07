import {
  ACCOUNT_STATES,
  ROLES,
  type AccountState,
  type AdminAccount,
  type AdminAccounts,
  type AdminOrganization,
  type Role,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { compareLabels, useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { Badge, type BadgeTone } from "@/portal/ui/badge";
import { Choice } from "@/portal/ui/choice";
import { DataTable, SortGlyph } from "@/portal/ui/data-table";
import { Filter } from "@/portal/ui/filter";
import { Icon } from "@/portal/ui/icon";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Pagination } from "@/portal/ui/pagination";
import { Panel } from "@/portal/ui/panel";
import { Property } from "@/portal/ui/property";
import { SearchInput } from "@/portal/ui/search-input";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { AccountActions } from "@/routes/app/admin-account-actions";
import { ActionStatus } from "@/routes/app/action-status";
import { ADMIN_ACCOUNTS_KEY, AnnounceContext, useActionStatus } from "@/routes/app/admin-actions";
import { InviteAccount } from "./invite";

import { AdminUserTabs } from "./tabs";

const stateTone: Record<AccountState, BadgeTone> = {
  active: "success",
  invited: "warning",
  blocked: "danger",
  inactive: "neutral",
};
const roleTone: Record<Role, BadgeTone> = {
  operator: "info",
  observer: "neutral",
  director: "info",
  manufacturer: "success",
  expert: "info",
  administrator: "warning",
};
type Entry = { account: AdminAccount; org: AdminOrganization };
const button = "button h-9 px-4 text-[13px]";
const sorts = ["recent", "name", "role"] as const;
type Order = (typeof sorts)[number];

export function AccountDirectory({
  actorId,
  orgId,
  initialState,
  initialRole,
}: {
  actorId: string;
  orgId: string;
  initialState?: string | null;
  initialRole?: string | null;
}) {
  const t = useTranslations("adminUsers"),
    a = useTranslations("adminAccounts"),
    roles = useTranslations("roles"),
    common = useTranslations("common");
  const locale = useLocale(),
    fmt = useFormat(),
    mobile = useSmallScreen();
  const { status, announce, dismiss } = useActionStatus();
  const result = useQuery({
    queryKey: [...ADMIN_ACCOUNTS_KEY, actorId, orgId],
    queryFn: ({ signal }) => api<AdminAccounts>("/v1/admin/accounts", { signal }),
    retry: false,
  });
  const [q, search] = useState(""),
    [state, states] = useState<string[]>(() => (ACCOUNT_STATES.some((s) => s === initialState) ? [initialState!] : []));
  const [role, setRoles] = useState<string[]>(() => (ROLES.some((r) => r === initialRole) ? [initialRole!] : []));
  const [sort, order] = useState<Order>("recent"),
    [page, at] = useState(1),
    [size, setSize] = useState(20);
  const filterSnapshot = useRef<{ state: string[]; role: string[]; sort: Order; page: number } | undefined>(undefined);
  const [detail, show] = useState<string | null>(null);
  const all = useMemo(
    () => (result.data?.organizations ?? []).flatMap((org) => org.accounts.map((account) => ({ account, org }))),
    [result.data],
  );
  const name = (x: Entry) => x.account.fullName?.trim() || x.account.email;
  const selected = all.find((x) => x.account.id === detail);
  const filtered = useMemo(() => {
    const needle = q.trim().toLocaleLowerCase(locale),
      compare = compareLabels(locale);
    return all
      .filter(
        (x) =>
          (!state.length || state.includes(x.account.state)) &&
          (!role.length || role.includes(x.account.role)) &&
          (!needle ||
            [x.account.fullName, x.account.email, x.org.name].some((s) =>
              s?.toLocaleLowerCase(locale).includes(needle),
            )),
      )
      .sort(
        (x, y) =>
          (sort === "recent"
            ? (y.account.lastSignInAt || "").localeCompare(x.account.lastSignInAt || "")
            : sort === "role"
              ? compare(roles(x.account.role), roles(y.account.role))
              : 0) ||
          compare(name(x), name(y)) ||
          x.account.id.localeCompare(y.account.id),
      );
  }, [all, q, state, role, sort, locale, roles]);
  const clean = () => {
    search("");
    states([]);
    setRoles([]);
    order("recent");
    at(1);
  };
  const narrowed = Boolean(q || state.length || role.length),
    visiblePage = Math.min(page, Math.max(1, Math.ceil(filtered.length / size)));
  const rows = filtered.slice((visiblePage - 1) * size, visiblePage * size);
  const stamp = (x: Entry) =>
    x.account.lastSignInAt ? (
      <time dateTime={x.account.lastSignInAt}>{fmt.dateTime(x.account.lastSignInAt)}</time>
    ) : (
      <span title={a("never")}>
        —<span className="sr-only">{a("never")}</span>
      </span>
    );
  const stateBadge = (x: Entry) => (
    <Badge key="status" label={a(`stateValue.${x.account.state}`)} tone={stateTone[x.account.state]} />
  );
  const roleBadge = (x: Entry) => <Badge key="role" label={roles(x.account.role)} tone={roleTone[x.account.role]} />;
  const pagination = (
    <Pagination
      scope="adminUsers"
      page={visiblePage}
      pageSize={size}
      total={filtered.length}
      onPage={at}
      onPageSize={(n) => {
        setSize(n);
        at(1);
      }}
    />
  );
  const ok = result.isSuccess && !result.isError;
  return (
    <AnnounceContext.Provider value={announce}>
      <section className="admin-page space-y-5" data-screen="ADM-02">
        <PageTitle title={t("title")} />
        <PortalPageTitle
          title={t("title")}
          subtitle={t("subtitle")}
          actions={ok && !mobile && <InviteAccount organizations={result.data.organizations} />}
        />
        <AdminUserTabs current="accounts" />
        <ActionStatus status={status} onDismiss={dismiss} dismissLabel={a("dismiss")} />
        {!ok ? (
          result.isError ? (
            <div className="imbc-card p-5" role="alert">
              <p>{a("loadError")}</p>
              <button className={button} onClick={() => void result.refetch()}>
                {common("retry")}
              </button>
            </div>
          ) : (
            <p role="status">{t("loading")}</p>
          )
        ) : (
          <div className="space-y-5" data-cabinet-result="admin-accounts">
            <div className="admin-kpis">
              {(
                [
                  ["total", "users", all.length],
                  ["active", "user-check", all.filter((x) => x.account.state === "active").length],
                  ["invited", "envelope-simple", all.filter((x) => x.account.state === "invited").length],
                  ["blocked", "user-minus", all.filter((x) => x.account.state === "blocked").length],
                ] as const
              ).map(([label, icon, n]) => (
                <article key={label} className="admin-kpi kpi-card" data-users-kpi={label}>
                  <div className="admin-kpi-label">
                    <h2>{t(label)}</h2>
                    <span>
                      <Icon name={icon} />
                    </span>
                  </div>
                  <strong className="kpi-value tabular-nums">{fmt.number(n)}</strong>
                  {label === "invited" && <p className="admin-kpi-caption">{t("pending")}</p>}
                </article>
              ))}
            </div>
            <MobileFilterDrawer
              scope="adminUsers"
              count={role.length + state.length}
              search={
                <SearchInput
                  value={q}
                  onChange={(s) => {
                    search(s);
                    at(1);
                  }}
                  placeholder={t("search")}
                />
              }
              onOpen={() => {
                filterSnapshot.current = { state, role, sort, page };
              }}
              onApply={() => {
                filterSnapshot.current = undefined;
              }}
              onCancel={() => {
                const prev = filterSnapshot.current;
                if (prev) {
                  states(prev.state);
                  setRoles(prev.role);
                  order(prev.sort);
                  at(prev.page);
                }
                filterSnapshot.current = undefined;
              }}
              onReset={() => {
                states([]);
                setRoles([]);
                order("recent");
                at(1);
              }}
            >
              {(searchControl) => (
                <div className="admin-toolbar">
                  {searchControl}
                  <Filter
                    id="admin-users-role"
                    label={a("role")}
                    options={ROLES.map((value) => ({ value, label: roles(value) }))}
                    value={role}
                    onChange={(v) => {
                      setRoles(v.map(String));
                      at(1);
                    }}
                  />
                  <Filter
                    id="admin-users-state"
                    label={t("status")}
                    options={ACCOUNT_STATES.filter(value => value !== "inactive" || state.includes(value) || all.some(({account}) => account.state === value)).map((value) => ({ value, label: a(`stateValue.${value}`) }))}
                    value={state}
                    onChange={(v) => {
                      states(v.map(String));
                      at(1);
                    }}
                  />
                  {narrowed && (
                    <button type="button" className="filter-btn" onClick={clean}>
                      {t("reset")}
                    </button>
                  )}
                  <div className="admin-toolbar-end">
                    <Choice
                      id="admin-user-order"
                      value={sort}
                      options={sorts.map((value) => ({ value, label: t(value) }))}
                      onChange={(s) => {
                        if (sorts.some((v) => v === s)) {
                          order(s as Order);
                          at(1);
                        }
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
              <div className="imbc-card p-5">
                <h2 className="section-title">{narrowed ? t("noMatches") : a("empty")}</h2>
                {/* C-32 (SYS-05): on a computer the one reset is in the toolbar; a phone keeps it here (drawer toolbar). */}
                {narrowed && mobile && (
                  <button type="button" onClick={clean} className={button}>
                    {t("reset")}
                  </button>
                )}
              </div>
            ) : mobile ? (
              <>
                <MobileCardList label={t("accounts")}>
                  {rows.map((x) => (
                    <MobileRowCard
                      key={x.account.id}
                      title={name(x)}
                      open={{ fa: "admin-user-detail", fv: x.account.id, onClick: () => show(x.account.id) }}
                      badges={[roleBadge(x), stateBadge(x)]}
                      fields={[
                        { label: a("email"), value: x.account.email },
                        { label: a("organization"), value: x.org.name },
                        { label: t("lastLogin"), value: stamp(x) },
                      ]}
                    />
                  ))}
                </MobileCardList>
                {pagination}
              </>
            ) : (
              <DataTable
                empty={t("noMatches")}
                rows={rows}
                rowKey={(x) => x.account.id}
                columnWidths={[27, 21, 17, 12, 15, 8]}
                footer={pagination}
                columns={[
                  {
                    id: "user",
                    header: t("user"),
                    cell: (x) => (
                      <div data-account={x.account.email}>
                        <button
                          type="button"
                          className="font-medium text-primary hover:underline text-left wrap-anywhere"
                          onClick={() => show(x.account.id)}
                        >
                          {name(x)}
                        </button>
                        <p className="text-xs text-slate-500 mt-1">
                          {x.account.email}
                          {x.account.id === actorId && <span> · {a("you")}</span>}
                        </p>
                      </div>
                    ),
                  },
                  { id: "organization", header: a("organization"), cell: (x) => x.org.name },
                  { id: "role", header: a("role"), cell: roleBadge },
                  { id: "status", header: t("status"), cell: stateBadge },
                  { id: "lastLogin", header: t("lastLogin"), cell: stamp },
                ]}
                rowActions={(x) => (
                  <AccountActions
                    account={x.account}
                    organizationType={x.org.type}
                    isSelf={x.account.id === actorId}
                  />
                )}
              />
            )}
          </div>
        )}
        {ok && selected && (
          <Panel open title={name(selected)} icon="user-circle" kind="admin-user-detail" onClose={() => show(null)}>
            <div className="space-y-4">
              <Property label={a("email")}>{selected.account.email}</Property>
              <Property label={a("organization")}>{selected.org.name}</Property>
              <Property label={a("role")}>{roleBadge(selected)}</Property>
              <Property label={t("status")}>{stateBadge(selected)}</Property>
              <Property label={t("lastLogin")}>{stamp(selected)}</Property>
            </div>
          </Panel>
        )}
      </section>
    </AnnounceContext.Provider>
  );
}
