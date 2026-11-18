import {
  can,
  catalogDownloadContext,
  catalogFilterSchema,
  type CatalogPage,
  COMMODITY_GROUPS,
  type Dashboard,
  type InternalCatalogPage,
  PROFILE_TIERS,
} from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { LinkIcon, SearchIcon, XIcon } from "lucide-react";
import { createLoader, debounce, useQueryStates } from "nuqs";
import { Link, useLocation } from "react-router";
import { toast } from "sonner";
import { useTranslations } from "use-intl";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Select, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CatalogDownloadAction } from "@/features/catalog-downloads/actions";
import { readCatalog, useCatalogSessionInvalidated } from "@/features/catalog-downloads/session-proof";
import { ownerKey, ownerScope, subscriptionsPath } from "@/features/export-subscriptions/api";
import { CreateSubscriptionAction } from "@/features/export-subscriptions/create-action";
import { useFormat } from "@/i18n/format";
import { ApiError } from "@/lib/api";
import { catalogParsers, serializeCatalog } from "@/lib/catalog-params";
import { meKey, useMe, type Me } from "@/lib/session";

import { CatalogAdvancedFilters } from "./catalog-advanced-filters";
import { CatalogDictionaryPick, MultiPick } from "./catalog-pickers";
import { FilterSelectContent } from "./filter-select";

/** Фильтры из записанного адреса страницы — теми же парсерами, что у полей. */
const loadCatalog = createLoader(catalogParsers);

/** Колонки результата (OPR-06); скелет загрузки занимает их все. */
const COLUMNS = [
  "name",
  "bin",
  "region",
  "groups",
  "mainTnved",
  "certificates",
  "surveyed",
  "tier",
  "verifiedAt",
  "status",
] as const;

type Tri = "any" | "true" | "false";
const tri = (v: boolean | null): Tri => (v === null ? "any" : v ? "true" : "false");
const fromTri = (v: string): boolean | null => (v === "any" ? null : v === "true");

export function CatalogView() {
  const t = useTranslations("common");
  const client = useQueryClient();
  const me = useMe({ revalidateSensitiveView: true });
  const invalidated = useCatalogSessionInvalidated(client);
  const session = me.data;
  if (me.error instanceof ApiError && [401, 403].includes(me.error.status))
    return <p role="alert">{t("error")}</p>;
  if (!session) return me.isError ? <p role="alert">{t("error")}</p> : <p role="status">{t("loading")}</p>;
  if (!session.gates.mfa || !session.gates.responsibility || session.gates.initialNdaRequired)
    return <p role="alert">{t("error")}</p>;
  const { role, organizationType } = session.user;
  if (!can(role, "catalog.search") || organizationType !== (role === "operator" || role === "observer" ? role : "imbc"))
    return <p role="alert">{t("error")}</p>;
  const identity = catalogDownloadContext(session.user);
  // Preserve same-owner write intent through a transient Me check; each new proof rereads private data.
  const authority = me.isSuccess && me.fetchStatus === "idle" && !invalidated;
  const proof = client.getQueryState(meKey)?.dataUpdateCount ?? 0;
  return <CatalogResults key={identity} identity={identity} session={session} refresh={me.refetch}
    authority={authority} sessionError={(me.isError || invalidated) && me.fetchStatus === "idle"} proof={proof} />;
}

function CatalogResults({ identity, session, refresh, authority, sessionError, proof }: {
  identity: string; session: Me; refresh: () => Promise<unknown>;
  authority: boolean; sessionError: boolean; proof: number;
}) {
  const t = useTranslations("catalog");
  const filterText = useTranslations("catalog.filters");
  const common = useTranslations("common");
  const format = useFormat();
  const client = useQueryClient();
  const tSubscriptions = useTranslations("exportSubscriptions");
  const subscriptionOwner = ownerScope(session);
  // Каждое изменение фильтра — новый адрес; history: push, чтобы «назад» возвращал прошлый поиск.
  // shallow: false — адаптер nuqs сообщает адрес и роутеру: иначе useLocation() в AppShell не видел бы
  // новых фильтров, и возврат после истёкшего сеанса потерял бы их.
  const [filters, setFilters] = useQueryStates(catalogParsers, { history: "push", shallow: false });
  // Поля показывают состояние nuqs сразу, а запрос строится из записанного адреса: ввод с задержкой
  // 350 мс даёт один запрос, и он совпадает с адресом, который вернёт returnTo (OPR-05).
  const { pathname, search } = useLocation();
  const query = serializeCatalog(loadCatalog(search));
  const valid = catalogFilterSchema.safeParse(Object.fromEntries(new URLSearchParams(query))).success;
  const requestAuthority = { identity, proof };

  const result = useQuery({
    queryKey: ["catalog", identity, proof, query],
    queryFn: ({ signal }) => readCatalog<CatalogPage | InternalCatalogPage>(client, requestAuthority, `/v1/catalog/search${query}`, signal),
    placeholderData: (previous, source) =>
      source?.queryKey[1] === identity && source.queryKey[2] === proof ? previous : undefined,
    enabled: authority && valid,
    gcTime: 0,
  });
  // Список регионов — из дашборда до появления справочника регионов (ADM-08).
  const regions = useQuery({
    queryKey: ["catalog", identity, proof, "regions"],
    queryFn: ({ signal }) => readCatalog<Dashboard>(client, requestAuthority, "/v1/dashboard", signal),
    select: (d) => d.byRegion.map((r) => r.region).sort(),
    enabled: authority && Boolean(can(session.user.role, "dashboard.read")),
    gcTime: 0,
  });

  const set = (patch: Partial<typeof filters>) => setFilters({ ...patch, page: patch.page ?? 1 });
  const setText = (patch: Partial<typeof filters>) =>
    setFilters({ ...patch, page: 1 }, { limitUrlUpdates: debounce(350) });
  const rows = result.isError ? undefined : result.data;
  const total = rows?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / (rows?.pageSize ?? 25)));
  // То, что пользователь видит в фильтрах, включая текст, набранный меньше 350 мс назад.
  const shown = serializeCatalog(filters);
  const hasFilters = shown !== "";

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

  return (
    <div className="flex flex-col gap-4">
      {!authority && (sessionError ? (
        <div className="flex items-center gap-2">
          <p role="alert">{common("error")}</p>
          <Button type="button" variant="outline" onClick={() => void refresh()}>{common("retry")}</Button>
        </div>
      ) : <p role="status">{common("loading")}</p>)}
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
            onChange={(e) => setFilters({ q: e.target.value, page: 1 }, { limitUrlUpdates: debounce(350) })}
          />
        </div>

        <MultiPick
          label={t("region")}
          options={(regions.isError ? [] : regions.data ?? []).map((r) => ({ value: r, label: r }))}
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
          onChange={(e) =>
            setFilters(
              { tnved: e.target.value.replace(/\D/g, "").slice(0, 10), page: 1 },
              { limitUrlUpdates: debounce(350) },
            )
          }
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
          <Button variant="ghost" onClick={() => setFilters(null)}>
            <XIcon />
            {common("reset")}
          </Button>
        )}
        <Button variant="outline" onClick={copyLink} disabled={!valid}>
          <LinkIcon />
          {t("copyLink")}
        </Button>
        <CatalogDownloadAction kind="catalog" me={session} target={query}
          ready={valid && shown === query && result.isSuccess &&
            result.fetchStatus === "idle" && !result.isPlaceholderData} />
        </>}
        {subscriptionOwner && <>
          {/* Keep mutation state and its operation key while Me is unresolved; this action renders nothing then. */}
          <CreateSubscriptionAction key={JSON.stringify(ownerKey(subscriptionOwner))}
            scope={subscriptionOwner} currentSearch={shown} refresh={refresh} authorityCurrent={authority} />
          {authority && <Link className={cn(buttonVariants({ variant: "ghost" }))} to={subscriptionsPath}>
            {tSubscriptions("title")}
          </Link>}
        </>}
      </div>

      {authority && <CatalogAdvancedFilters authority={requestAuthority} filters={filters} set={set} setText={setText} />}
      {authority && !valid && (
        <p role="alert" className="text-sm text-destructive">
          {filterText("invalid")}
        </p>
      )}

      {authority && valid && (
        <>
          <div className="text-sm text-muted-foreground">
            {rows && t("found", { count: total, total: format.number(total) })}
          </div>

          <div className={cn("rounded-lg border", result.isFetching && "opacity-70 transition-opacity")}>
            <Table>
              <TableHeader>
                <TableRow>
                  {COLUMNS.map((column) => (
                    <TableHead key={column}>{t(`columns.${column}`)}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.isPending &&
                  Array.from({ length: 6 }, (_, i) => (
                    <TableRow key={i}>
                      <TableCell colSpan={COLUMNS.length}>
                        <Skeleton className="h-5 w-full" />
                      </TableCell>
                    </TableRow>
                  ))}
                {rows?.items.map((c) => (
                  <TableRow key={c.profileId}>
                    <TableCell>
                      {/* Строка открывает страницу компании; «Назад» на ней вернёт эти фильтры (OPR-06). */}
                      <Link
                        to={`/companies/${c.profileId}`}
                        state={{ from: search }}
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {c.nameRu}
                      </Link>
                      <div className="text-xs text-muted-foreground">{c.nameEn}</div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{c.bin}</TableCell>
                    <TableCell>{c.regions?.length ? c.regions.join(", ") : c.region || "—"}</TableCell>
                    <TableCell className="space-x-1">
                      {c.commodityGroups.map((g) => (
                        <Badge key={g} variant="secondary">
                          {g}
                        </Badge>
                      ))}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{c.mainTnved ?? "—"}</TableCell>
                    <TableCell className="text-xs">{c.certificateTypes.join(", ") || "—"}</TableCell>
                    <TableCell>{c.siteSurveyed === null ? "—" : common(c.siteSurveyed ? "yes" : "no")}</TableCell>
                    {/* Тир — у каждой строки, и у unresponsive тоже (OPR-06, IMBC-22). Короткая подпись не
                    расширяет таблицу; полная — в фильтре. */}
                    <TableCell>
                      {c.tier ? <Badge variant="secondary">{t(`tierShort.${c.tier}`)}</Badge> : "—"}
                    </TableCell>
                    <TableCell className="text-xs">{format.date(c.verifiedAt)}</TableCell>
                    <TableCell>
                      {c.updateStatus ? (
                        <Badge variant={c.updateStatus === "active" ? "default" : "outline"}>
                          {t(`status.${c.updateStatus}`)}
                        </Badge>
                      ) : (
                        "—"
                      )}
                      {c.pendingChanges && <div className="mt-1 text-xs text-muted-foreground">{t("pending")}</div>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {rows && rows.items.length === 0 && (
              <Empty>
                <EmptyHeader>
                  <EmptyDescription>{t("empty")}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
            {result.isError && (
              <div className="flex items-center justify-between p-4 text-sm text-destructive">
                {common("error")}
                <Button size="sm" variant="outline" onClick={() => result.refetch()}>
                  {common("retry")}
                </Button>
              </div>
            )}
          </div>

          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 text-sm">
              <span className="text-muted-foreground">
                {t("page", { page: format.number(filters.page), pages: format.number(pages) })}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={filters.page <= 1}
                onClick={() => set({ page: filters.page - 1 })}
              >
                {t("prev")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={filters.page >= pages}
                onClick={() => set({ page: filters.page + 1 })}
              >
                {t("next")}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
