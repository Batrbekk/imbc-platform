// ADM-08, ADM-09, ADM-11: «Система и API → Справочники» по прототипу (`js/roles/admin.js` references): панель фильтров
// с выбором справочника, поиском и «Добавить запись», таблица «Наименование / Товарная группа / Статус / ⋯» и карточка
// записи в шторке. Функции ТЗ, которых в прототипе нет, сохранены в той же вёрстке: код значения, отбор по состоянию,
// переключатель «Обязательный» (ADM-09) и образец оргструктуры (ADM-11, блоком после «Статуса интеграций», см. system.tsx).
// Код значения — в карточке записи, в строке таблицы только наименование, как в прототипе. Состояние — в адресе.
import { can, DICTIONARY_CODES, DICTIONARY_ENTRY_STATUSES, type DictionaryEntriesPage, type DictionaryEntry } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { debounce, useQueryStates } from "nuqs";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { useTranslations } from "use-intl";

import { api } from "@/lib/api";
import { entriesPath, hasMandatoryMark, isClosedDictionary, loadPortalReferences, parentDictionaryOf, portalReferencesParsers } from "@/lib/references-params";
import { useMe } from "@/lib/session";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { Choice } from "@/portal/ui/choice";
import { DataTable } from "@/portal/ui/data-table";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { FilterChoice } from "@/portal/ui/filter-choice";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { Pagination } from "@/portal/ui/pagination";
import { Panel } from "@/portal/ui/panel";
import { Property } from "@/portal/ui/property";
import { SearchInput } from "@/portal/ui/search-input";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { ActionStatus } from "@/routes/app/action-status";
import { AnnounceContext, useActionStatus } from "@/routes/app/admin-actions";
import { REFERENCES_KEY, useEntryName } from "@/routes/app/references-actions";
import { AddEntryDialog } from "@/routes/app/references-dialogs";
import { EntryActions, GroupBadge, MandatoryCell } from "@/routes/app/references-entries";

export function PortalReferences() {
  const t = useTranslations("references"),
    p = useTranslations("portalReferences"),
    common = useTranslations("common"),
    me = useMe(),
    small = useSmallScreen(),
    entryName = useEntryName();
  const role = me.data?.user.role;
  const canManage = role !== undefined && can(role, "reference.manage") !== null && !small;
  const { status, announce, dismiss } = useActionStatus();
  const [params, setParams] = useQueryStates(portalReferencesParsers, { history: "push", shallow: false });
  const applied = loadPortalReferences(useLocation().search);
  const list = applied.list;
  const anchor = useRef<HTMLDivElement>(null);
  const [opened, open] = useState<DictionaryEntry | null>(null);
  const snapshot = useRef<{ list: typeof params.list; status: typeof params.status } | null>(null);
  const entries = useQuery({
    queryKey: [...REFERENCES_KEY, "entries", applied.list, applied.q.trim(), applied.status, applied.page],
    queryFn: ({ signal }) => api<DictionaryEntriesPage>(entriesPath(applied), { signal }),
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[2] === applied.list ? previous : undefined),
  });
  const data = entries.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const lastPage = data && !entries.isPlaceholderData && data.items.length === 0 && data.total > 0 ? pages : null;
  useEffect(() => {
    if (lastPage !== null && applied.page > lastPage) void setParams({ page: lastPage }, { history: "replace" });
  }, [lastPage, applied.page, setParams]);
  const grouped = parentDictionaryOf(list) !== null,
    mandatory = hasMandatoryMark(list),
    closed = isClosedDictionary(list);
  const row = { dictionary: list, canManage, status: applied.status, focusAnchor: anchor };
  const state = (e: DictionaryEntry) => <Badge key="state" label={p(e.retiredAt ? "retired" : "active")} tone={e.retiredAt ? "neutral" : "success"} />;
  const filtering = Boolean(params.q || applied.status !== "active");
  const add = canManage && !closed && <AddEntryDialog dictionary={list} trigger={<Button icon="plus" label={p("add")} />} fallbackFocus={anchor} />;
  return (
    <AnnounceContext.Provider value={announce}>
      <div className="space-y-5" data-cabinet-result="admin-references" data-dictionary={list}>
        <ActionStatus status={status} onDismiss={dismiss} dismissLabel={t("dismiss")} />
        {/* 01.12.2026: на телефоне — поиск и «Фильтры» над нижней шторкой (выбор справочника и состояния), как в прототипе. */}
        <MobileFilterDrawer
          scope="adminDir"
          count={applied.status !== "active" ? 1 : 0}
          search={
            <SearchInput
              value={params.q}
              placeholder={p("search")}
              onChange={(value) => void setParams({ q: value || null, page: null }, { limitUrlUpdates: debounce(350) })}
            />
          }
          onOpen={() => {
            snapshot.current = { list: params.list, status: params.status };
          }}
          onApply={() => {
            snapshot.current = null;
          }}
          onCancel={() => {
            const before = snapshot.current;
            snapshot.current = null;
            if (before && (before.list !== params.list || before.status !== params.status))
              void setParams({ list: before.list, status: before.status, ...(before.list !== params.list ? { q: null } : {}), page: null });
          }}
          onReset={() => void setParams({ status: null, page: null })}
        >
          {(searchControl) => (
            <div className="admin-toolbar">
              <Choice
                id="admin-directory-kind"
                value={params.list}
                ariaLabel={t("listLabel")}
                options={DICTIONARY_CODES.map((code) => ({ value: code, label: t(`list.${code}`) }))}
                onChange={(value) => {
                  const code = DICTIONARY_CODES.find((c) => c === value);
                  if (code) void setParams({ list: code, q: null, status: null, page: null });
                }}
              />
              {searchControl}
              <FilterChoice
                id="admin-directory-status"
                label={p("status")}
                value={applied.status}
                emptyValue="active"
                options={DICTIONARY_ENTRY_STATUSES.map((value) => ({ value, label: p(`show.${value}`) }))}
                onChange={(value) => {
                  const next = DICTIONARY_ENTRY_STATUSES.find((s) => s === value);
                  void setParams({ status: next && next !== "active" ? next : null, page: null });
                }}
              />
              {!small && filtering && <Button small icon="x" label={p("reset")} onClick={() => void setParams({ q: null, status: null, page: null })} />}
              {add && <div className="admin-toolbar-end">{add}</div>}
            </div>
          )}
        </MobileFilterDrawer>
        {(closed || mandatory) && <p className="admin-secondary">{closed ? t("closedHint") : t("mandatoryHint")}</p>}
        <div ref={anchor} tabIndex={-1} className="outline-none" aria-label={t(`list.${list}`)}>
          {entries.isError && !data ? (
            <ErrorState onRetry={() => void entries.refetch()} />
          ) : !data ? (
            <p role="status">{common("loading")}</p>
          ) : data.items.length === 0 ? (
            data.total > 0 ? null : (
              <div className="imbc-card">
                <EmptyState icon="books"
                  title={applied.q.trim() ? t("noResults", { q: applied.q.trim() }) : applied.status === "retired" ? t("emptyRetired") : applied.status === "active" && data.dictionary.retired ? t("emptyActive") : t("empty")}
                  action={applied.q.trim() ? <Button small icon="x" label={p("reset")} onClick={() => void setParams({ q: null, page: null })} /> : add || undefined}
                />
              </div>
            )
          ) : small ? (
            <MobileCardList label={t(`list.${list}`)}>
              {data.items.map((e) => (
                <MobileRowCard
                  key={e.id}
                  title={entryName(e)}
                  open={{ fa: "admin-directory-detail", fv: e.id, onClick: () => open(e) }}
                  badges={[state(e)]}
                  fields={[{ label: t("code"), value: e.code }, ...(grouped ? [{ label: t("group"), value: e.parentCode ?? "—" }] : [])]}
                />
              ))}
            </MobileCardList>
          ) : (
            <DataTable
              rows={[...data.items]}
              rowKey={(e) => e.id}
              empty={t("empty")}
              columns={[
                {
                  id: "name",
                  header: p("name"),
                  cell: (e) => (
                    <div data-entry={e.code}>
                      <button type="button" className="font-medium text-primary hover:underline text-left" data-fa="admin-directory-detail" data-fv={e.id} onClick={() => open(e)}>
                        {entryName(e)}
                      </button>
                    </div>
                  ),
                },
                ...(grouped ? [{ id: "group", header: t("group"), cell: (e: DictionaryEntry) => <GroupBadge entry={e} /> }] : []),
                ...(mandatory ? [{ id: "mandatory", header: t("mandatory"), cell: (e: DictionaryEntry) => <MandatoryCell entry={e} accessibleName={entryName(e)} {...row} /> }] : []),
                { id: "status", header: p("status"), cell: state },
              ]}
              rowActions={canManage ? (e) => <EntryActions entry={e} accessibleName={entryName(e)} {...row} /> : undefined}
              footer={
                data.total > data.pageSize ? (
                  <Pagination scope="adminDir" page={data.page} pageSize={data.pageSize} total={data.total} onPage={(page) => void setParams({ page: page === 1 ? null : page })} />
                ) : undefined
              }
            />
          )}
        </div>
        {small && data && data.total > data.pageSize && (
          <Pagination scope="adminDir" page={data.page} pageSize={data.pageSize} total={data.total} onPage={(page) => void setParams({ page: page === 1 ? null : page })} />
        )}
        {opened && (
          <Panel open kind="directory-detail" icon="book-open" title={entryName(opened)} onClose={() => open(null)}>
            <div className="space-y-4">
              <Property label={p("directory")}>{t(`list.${list}`)}</Property>
              <Property label={t("code")}>{opened.code}</Property>
              <Property label={t("nameRu")}>{opened.names.ru ?? "—"}</Property>
              <Property label={t("nameKk")}>{opened.names.kk ?? "—"}</Property>
              <Property label={t("nameEn")}>{opened.names.en ?? "—"}</Property>
              {grouped && <Property label={t("group")}>{opened.parentCode ?? "—"}</Property>}
              {mandatory && <Property label={t("mandatory")}>{t(opened.mandatory ? "yes" : "no")}</Property>}
              <Property label={p("status")}>{state(opened)}</Property>
            </div>
          </Panel>
        )}
      </div>
    </AnnounceContext.Provider>
  );
}
