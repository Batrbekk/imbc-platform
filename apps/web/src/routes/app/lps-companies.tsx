import { can, entryDisplayName, lpsCompanyQuerySchema, type LpsCompanyRead } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { SessionStatus } from "@/components/auth/session-status";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { lpsApi } from "@/features/lps/api";
import { isLpsStaff, useLpsAuthority } from "@/features/lps/authority";
import { LpsStaffBoundary } from "@/features/lps/authority-boundary";
import { LpsCompanyEditor } from "@/features/lps/company-editor";
import { LpsDeleteDialog } from "@/features/lps/delete-dialog";
import { LpsError, LpsLeaveGuard } from "@/features/lps/feedback";
import { useFormat } from "@/i18n/format";
import { useMe } from "@/lib/session";
import { Pagination } from "@/portal/ui/pagination";
import { PAGE_SIZES } from "@/portal/ui/table-layout";
import { Button as PortalButton, buttonClass } from "@/portal/ui/button";
import { DataTable, type DataTableColumn } from "@/portal/ui/data-table";
import { EmptyFiltered, EmptyState } from "@/portal/ui/empty-state";
import { Icon } from "@/portal/ui/icon";
import { RowMenu } from "@/portal/ui/row-menu";
import { ListToolbar } from "@/portal/ui/list-toolbar";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { SearchInput } from "@/portal/ui/search-input";
import { toast } from "@/portal/ui/toast-store";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
export function LpsCompaniesPage() { return <LpsStaffBoundary><ScopedCompaniesPage /></LpsStaffBoundary>; }

function ScopedCompaniesPage() {
  const t = useTranslations("lps"), locale = useLocale() as "en" | "ru" | "kk", format = useFormat(), me = useMe(), [search, setSearch] = useSearchParams();
  const authority = useLpsAuthority(), client = useQueryClient(), small = useSmallScreen();
  const [editor, setEditor] = useState<LpsCompanyRead | null | undefined>(), [deleted, setDeleted] = useState<LpsCompanyRead | null>(null), [dirty, setDirty] = useState(false), [pending, setPending] = useState(false);
  const q = search.get("q") ?? "", parsed = lpsCompanyQuerySchema.safeParse({ q, offset: search.get("offset") ?? 0, locale }), offset = parsed.success ? parsed.data.offset : 0;
  const allowed = authority.visible, editable = !authority.readOnlyViewport && Boolean(isLpsStaff(me.data) && can(me.data.user.role, "lps.edit"));
  // C-06 (SYS-05): the shared «На странице» control (10/20/50/100, 20 by default); the size lives in the address.
  const limit = PAGE_SIZES.find((n) => n === Number(search.get("limit"))) ?? 20;
  const keep = (next: { q?: string; offset?: number; limit?: number }) => {
    const size = next.limit ?? limit, text = next.q ?? q;
    setSearch({ ...(text ? { q: text } : {}), ...(size !== 20 ? { limit: String(size) } : {}), ...(next.offset ? { offset: String(next.offset) } : {}) });
  };
  const queryKey = [...authority.key, "companies-page", locale, q, offset, limit];
  const params = new URLSearchParams({ q, offset: String(offset), limit: String(limit), locale }).toString();
  const result = useQuery({ queryKey, enabled: allowed && parsed.success, gcTime: 0,
    queryFn: ({ signal }) => authority.read(signal, () => lpsApi.companies(params, signal)) });
  const retry = () => void authority.recover(async signal => {
    for (const id of new Set([editor?.id, deleted?.id].filter((id): id is string => !!id))) {
      await authority.read(signal, () => lpsApi.company(id, locale, signal));
    }
    client.setQueryData(queryKey, await authority.read(signal, () => lpsApi.companies(params, signal)));
  });
  const title = <PageTitle title={t("companies")} />;
  if (!me.data) return <>{title}<SessionStatus error={me.isError} retry={() => void me.refetch()} /></>;
  if (!isLpsStaff(me.data)) return <>{title}<Alert variant="destructive"><AlertDescription>{t("errors.forbidden")}</AlertDescription></Alert></>;
  if (!parsed.success) return <>{title}<Alert variant="destructive"><AlertDescription>{t("invalidFilters")}</AlertDescription></Alert><Button onClick={() => setSearch({})}>{t("clearFilters")}</Button></>;
  // Решение владельца 06.12.2026: экрана нет в прототипе — он остаётся, но выглядит как реестр «Локализация» рядом:
  // заголовок страницы с действиями, общий тулбар поиска, таблица-карточка `DataTable`, на телефоне — карточки строк.
  const countries = (row: LpsCompanyRead) =>
    row.countries.length ? row.countries.map((item) => entryDisplayName(item.names, locale, item.code)).join(", ") : t("unknown");
  const columns: DataTableColumn<LpsCompanyRead>[] = [
    { id: "company", header: t("columns.company"), cell: (row) => <span className="font-medium text-slate-900 wrap-anywhere">{row.name}</span> },
    { id: "countries", header: t("columns.countries"), cell: countries },
    { id: "savedAt", header: t("savedAt"), cell: (row) => <span className="tabular-nums">{format.dateTime(row.updatedAt)}</span> },
  ];
  const actions = (row: LpsCompanyRead) => (
    <RowMenu name={row.name} items={[
      { id: "edit", icon: "pencil-simple", label: t("edit"), onSelect: () => {setEditor(row); setDirty(false);} },
      { id: "delete", icon: "trash", danger: true, label: t("delete"), onSelect: () => setDeleted(row) },
    ]}/>
  );
  return <section className="space-y-5" data-screen="LPS-CO">{title}<LpsLeaveGuard dirty={dirty} pending={pending} />{!authority.visible ? <LpsError error={authority.error} retry={retry} /> : <>
    <PortalPageTitle title={t("companies")} subtitle={t("companyDescription")} actions={<>
      <Link to="/lps" className={buttonClass()}><Icon name="arrow-left" /><span>{t("title")}</span></Link>
      {editable && <PortalButton primary icon="plus" label={t("newCompany")} onClick={() => { setEditor(null); setDirty(false); }} />}
    </>} />
    <CompanySearch initial={q} search={(q) => keep({ q, offset: 0 })} />
    {result.isError ? <LpsError error={result.error} retry={() => void result.refetch()} /> : result.isPending ? <p role="status">{t("loading")}</p> : result.data && <>
      <p data-cabinet-result="lps-companies" role="status" className="section-subtitle">{t("foundCompanies", { count: result.data.total, total: format.number(result.data.total) })}</p>
      {!result.data.items.length ? <div className="imbc-card">{q ? <EmptyFiltered scope="lps-companies" title={t("noMatches")} onReset={() => keep({ q: "", offset: 0 })} /> : <EmptyState icon="buildings" title={t("emptyCompanies")} />}</div>
        : small ? <MobileCardList label={t("companies")}>{result.data.items.map((row) => <MobileRowCard key={row.id} title={row.name}
          fields={[{ label: t("columns.countries"), value: countries(row) }, { label: t("savedAt"), value: format.dateTime(row.updatedAt) }]} />)}</MobileCardList>
        : <DataTable columns={columns} rows={result.data.items} rowKey={(row) => row.id} empty={null} rowActions={editable ? actions : undefined}
          columnWidths={editable ? [40, 32, 20, 8] : [44, 34, 22]} />}
      <Pagination scope="lpsCompanies" page={Math.floor(offset / limit) + 1} pageSize={limit} total={result.data.total} onPage={(page) => keep({ offset: (page - 1) * limit })} onPageSize={(size) => keep({ limit: size, offset: 0 })} />
    </>}
    </>}
    {editor !== undefined && editable && <LpsCompanyEditor retry={retry} initial={editor} onDirtyChange={setDirty} onPendingChange={setPending} onClose={() => { setEditor(undefined); setDirty(false); setPending(false); }} onSaved={() => { setEditor(undefined); setDirty(false); setPending(false); toast(t("saved")); }} />}
    {deleted && editable && <LpsDeleteDialog retry={retry} kind="company" id={deleted.id} name={deleted.name} onPendingChange={setPending} onClose={() => { setDeleted(null); setPending(false); }} onDeleted={() => { setDeleted(null); setPending(false); toast(t("deleted")); }} />}
  </section>;
}
function CompanySearch({ initial, search }: { initial: string; search: (value: string) => void }) {
  const t = useTranslations("lps"), [value, setValue] = useState(initial), small = useSmallScreen();
  const timer=useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [lastSearch,setLastSearch]=useState(initial);
  if(lastSearch!==initial){setLastSearch(initial);setValue(initial)}
  useEffect(()=>()=>clearTimeout(timer.current),[initial]);
  const submit=(next:string)=>{clearTimeout(timer.current);if(next.trim()!==initial) search(next.trim())};
  const change=(next:string)=>{setValue(next);clearTimeout(timer.current);if(!next) submit("");else timer.current=setTimeout(()=>submit(next),250)};
  return <ListToolbar id="lps-companies-toolbar" reset={small ? undefined : { scope: "lps-companies", filtersActive: !!initial||!!value, onReset: () => { setValue(""); submit(""); } }}
    search={<form role="search" aria-label={t("companySearch")} className="w-full" onSubmit={(event) => { event.preventDefault(); submit(value); }}>
      <SearchInput value={value} onChange={change} placeholder={t("companySearch")} />
      <button className="sr-only" type="submit" tabIndex={-1} aria-hidden="true">{t("searchAction")}</button>
    </form>} />;
}
