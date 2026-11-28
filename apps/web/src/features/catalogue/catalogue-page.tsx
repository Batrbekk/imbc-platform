import {
  can,
  catalogDownloadContext,
  COMMODITY_GROUPS,
  PROFILE_TIERS,
  type Role,
} from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { LinkIcon, SearchIcon, XIcon } from "lucide-react";
import { type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { toast } from "sonner";
import { useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CatalogDownloadAction } from "@/features/catalog-downloads/actions";
import { useCatalogSessionInvalidated } from "@/features/catalog-downloads/session-proof";
import { ownerKey, ownerScope, subscriptionsPath } from "@/features/export-subscriptions/api";
import { CreateSubscriptionAction } from "@/features/export-subscriptions/create-action";
import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { meKey, useMe, type Me } from "@/lib/session";
import { ErrorState } from "@/portal/ui/error-state";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { CatalogAdvancedFilters } from "@/routes/app/catalog-advanced-filters";
import { CatalogDictionaryPick, MultiPick } from "@/routes/app/catalog-pickers";
import { FilterSelectContent } from "@/routes/app/filter-select";

import { CatalogueTable } from "./catalogue-table";
import { useCatalogueLabels } from "./catalogue-labels";
import { useCatalogueSearch } from "./use-catalogue-search";

type Tri = "any" | "true" | "false";
const tri = (v: boolean | null): Tri => (v === null ? "any" : v ? "true" : "false");
const fromTri = (v: string): boolean | null => (v === "any" ? null : v === "true");

/** OP-02: гейты сеанса — как у прежнего `CatalogView`; результаты — в `CatalogueWorkspace` с ключом по владельцу. */
/** Рамка экрана OP-02: единственный `PageTitle` и шапка в любом состоянии страницы, в том числе до подтверждения сеанса. */
function CatalogueFrame({ subtitle, actions, children }: { subtitle?: string; actions?: ReactNode; children?: ReactNode }) {
  const portal = useTranslations("portal.catalogue");
  return (
    <section data-screen="OP-02" className="space-y-5">
      <PageTitle title={portal("title")} />
      <PortalPageTitle title={portal("title")} subtitle={subtitle} actions={actions} />
      {children}
    </section>
  );
}

/** OP-02: гейты сеанса — как у прежнего `CatalogView`; результаты — в `CatalogueWorkspace` с ключом по владельцу. */
export function CataloguePage() {
  const t = useTranslations("common");
  const client = useQueryClient();
  const me = useMe({ revalidateSensitiveView: true });
  const invalidated = useCatalogSessionInvalidated(client);
  const session = me.data;
  if (me.error instanceof ApiError && [401, 403].includes(me.error.status))
    return <CatalogueFrame><p role="alert">{t("error")}</p></CatalogueFrame>;
  if (!session)
    return <CatalogueFrame>{me.isError ? <p role="alert">{t("error")}</p> : <p role="status">{t("loading")}</p>}</CatalogueFrame>;
  if (!session.gates.mfa || !session.gates.responsibility || session.gates.initialNdaRequired)
    return <CatalogueFrame><p role="alert">{t("error")}</p></CatalogueFrame>;
  const { role, organizationType } = session.user;
  if (!can(role, "catalog.search") || organizationType !== (role === "operator" || role === "observer" ? role : "imbc"))
    return <CatalogueFrame><p role="alert">{t("error")}</p></CatalogueFrame>;
  const identity = catalogDownloadContext(session.user);
  // Preserve same-owner write intent through a transient Me check; each new proof rereads private data.
  const authority = me.isSuccess && me.fetchStatus === "idle" && !invalidated;
  const proof = client.getQueryState(meKey)?.dataUpdateCount ?? 0;
  return <CatalogueWorkspace key={identity} identity={identity} session={session} refresh={me.refetch}
    authority={authority} sessionError={(me.isError || invalidated) && me.fetchStatus === "idle"} proof={proof} />;
}

function CatalogueWorkspace({ identity, session, refresh, authority, sessionError, proof }: {
  identity: string; session: Me; refresh: () => Promise<unknown>;
  authority: boolean; sessionError: boolean; proof: number;
}) {
  const t = useTranslations("catalog");
  const portal = useTranslations("portal.catalogue");
  const filterText = useTranslations("catalog.filters");
  const common = useTranslations("common");
  const tSubscriptions = useTranslations("exportSubscriptions");
  const format = useFormat();
  const { pathname, search } = useLocation();
  const subscriptionOwner = ownerScope(session);
  const role: Role = session.user.role;
  const { filters, set, setText, reset, query, shown, valid, pageSize, result, ready, requestAuthority } =
    useCatalogueSearch({ identity, proof, authority });
  const labels = useCatalogueLabels(requestAuthority, role, authority);

  const hasFilters = shown !== "";
  const rows = result.isError ? undefined : result.data;

  // Base UI показывает в SelectValue подпись из items, а не сырое значение из адреса.
  const triItems = [
    { value: "any", label: common("any") },
    { value: "true", label: common("yes") },
    { value: "false", label: common("no") },
  ];
  const sortItems = [
    { value: "name", label: t("sortName") },
    { value: "verified_at", label: t("sortVerified") },
    { value: "region", label: t("sortRegion") },
  ];

  const copyLink = async () => {
    try {
      // Адрес строит URL, как и сам браузер: абсолютный, не-ASCII символы закодированы (OPR-05).
      await navigator.clipboard.writeText(new URL(pathname + shown, window.location.origin).href);
      toast.success(t("linkCopied"));
    } catch {
      // Буфер обмена недоступен (нет разрешения, не HTTPS): сообщение вместо необработанной ошибки.
      toast.error(t("linkCopyFailed"));
    }
  };

  // До задачи 6 шапка держит прежние действия: ссылка, выгрузка, подписки.
  const actions = (
    <>
      {authority && (
        <Button variant="outline" onClick={copyLink} disabled={!valid}>
          <LinkIcon />
          {t("copyLink")}
        </Button>
      )}
      {authority && <CatalogDownloadAction kind="catalog" me={session} target={query} ready={ready} />}
      {subscriptionOwner && <>
        {/* Keep mutation state and its operation key while Me is unresolved; this action renders nothing then. */}
        <CreateSubscriptionAction key={JSON.stringify(ownerKey(subscriptionOwner))}
          scope={subscriptionOwner} currentSearch={shown} refresh={refresh} authorityCurrent={authority} />
        {authority && <Link className={cn(buttonVariants({ variant: "ghost" }))} to={subscriptionsPath}>
          {tSubscriptions("title")}
        </Link>}
      </>}
    </>
  );

  return (
    <CatalogueFrame
      subtitle={authority && rows && valid ? portal("subtitle", { count: rows.total, total: format.number(rows.total) }) : undefined}
      actions={actions}
    >
      {!authority && (sessionError ? (
        <ErrorState title={common("error")} onRetry={() => void refresh()} />
      ) : <p role="status">{common("loading")}</p>)}
      {/* Прежняя строка фильтров — до задачи 5 переносится как есть. */}
      <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {authority && <>
        <div className="relative min-w-64 flex-1">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          {/* Поля следуют адресу: «Сбросить» и «Назад» меняют и их текст (OPR-05). */}
          <Input
            className="pl-8"
            maxLength={200}
            placeholder={t("query")}
            value={filters.q}
            onChange={(e) => setText({ q: e.target.value })}
          />
        </div>

        <MultiPick
          label={t("region")}
          options={labels.regionOptions.map((r) => ({ value: String(r.value), label: r.label }))}
          value={filters.region}
          onChange={(region) => set({ region })}
        />
        <MultiPick
          label={t("group")}
          options={COMMODITY_GROUPS.map((g) => ({ value: g, label: t("groupValue", { group: g }) }))}
          value={filters.group}
          onChange={(group) => set({ group: group as typeof filters.group })}
        />
        <MultiPick
          label={t("tier")}
          options={PROFILE_TIERS.map((tier) => ({ value: tier, label: t(`tierValue.${tier}`) }))}
          value={filters.tier}
          onChange={(tier) => set({ tier: tier as typeof filters.tier })}
        />
        <CatalogDictionaryPick
          authority={requestAuthority}
          kind="commodity_type"
          label={filterText("type")}
          value={filters.type}
          onChange={(type) => set({ type })}
        />
        <CatalogDictionaryPick
          authority={requestAuthority}
          kind="certificate_type"
          label={filterText("cert")}
          value={filters.cert}
          onChange={(cert) => set({ cert })}
        />
        <Select
          items={triItems}
          value={tri(filters.surveyed)}
          onValueChange={(v) => v !== null && set({ surveyed: fromTri(v) })}
        >
          <SelectTrigger className="w-auto" aria-label={t("surveyed")}>
            <span className="text-muted-foreground">{t("surveyed")}:</span>
            <SelectValue />
          </SelectTrigger>
          <FilterSelectContent>
            {triItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </FilterSelectContent>
        </Select>

        <Select
          items={triItems}
          value={tri(filters.unifiedRegister)}
          onValueChange={(v) => v !== null && set({ unifiedRegister: fromTri(v) })}
        >
          <SelectTrigger className="w-auto" aria-label={t("unifiedRegister")}>
            <span className="text-muted-foreground">{t("unifiedRegister")}:</span>
            <SelectValue />
          </SelectTrigger>
          <FilterSelectContent>
            {triItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </FilterSelectContent>
        </Select>

        <Input
          className="w-40"
          inputMode="numeric"
          placeholder={t("tnved")}
          title={t("tnvedHint")}
          value={filters.tnved}
          onChange={(e) => setText({ tnved: e.target.value.replace(/\D/g, "").slice(0, 10) })}
        />

        <Select
          items={sortItems}
          value={filters.sort}
          onValueChange={(v) => v !== null && set({ sort: v as typeof filters.sort })}
        >
          <SelectTrigger className="w-auto" aria-label={t("sort")}>
            <SelectValue />
          </SelectTrigger>
          <FilterSelectContent>
            {sortItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </FilterSelectContent>
        </Select>

        {hasFilters && (
          <Button variant="ghost" onClick={reset}>
            <XIcon />
            {common("reset")}
          </Button>
        )}
        </>}
      </div>

      {authority && <CatalogAdvancedFilters authority={requestAuthority} filters={filters} set={set} setText={setText} />}
      {authority && !valid && (
        <p role="alert" className="text-sm text-destructive">
          {filterText("invalid")}
        </p>
      )}
      </div>

      {authority && valid && (
        <div className={cn(result.isFetching && "opacity-70 transition-opacity")}>
          <CatalogueTable
            data={rows}
            error={result.isError}
            onRetry={() => void result.refetch()}
            search={search}
            labels={labels}
            role={role}
            sort={filters.sort}
            onSort={(sort) => set({ sort })}
            page={filters.page}
            pageSize={pageSize}
            onPage={(page) => set({ page })}
            onPageSize={(size) => set({ pageSize: size })}
            onReset={reset}
          />
        </div>
      )}
    </CatalogueFrame>
  );
}
