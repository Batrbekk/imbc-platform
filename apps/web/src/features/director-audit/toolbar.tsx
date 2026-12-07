import { type DirectorAuditPage } from "@imbc/contracts";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { useTranslations } from "use-intl";
import { SearchInput } from "@/portal/ui/search-input";
import { Filter } from "@/portal/ui/filter";
import { Choice } from "@/portal/ui/choice";
import { PeriodFilter } from "@/portal/ui/period-filter";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { Button } from "@/portal/ui/button";
import { SortGlyph } from "@/portal/ui/data-table";
import { Icon } from "@/portal/ui/icon";
import { facets } from "./params";
import { useAuditLabels } from "./labels";
import type { directorAuditQuerySchema } from "@imbc/contracts";
type Query = ReturnType<typeof directorAuditQuerySchema.parse>;
type Change = Record<string, string | string[] | null>;
export function AuditToolbar({
  query,
  choices,
  mobileExport,
  change,
  reset,
}: {
  query: Query;
  mobileExport: ReactNode;
  choices?: DirectorAuditPage["facets"];
  change: (patch: Change) => void;
  reset: () => void;
}) {
  const t = useTranslations("directorAudit"),
    shellRole = useTranslations("portal.roles"),
    labels = useAuditLabels(),
    [term, setTerm] = useState(query.q),
    [previous, setPrevious] = useState(query.q);
  if (previous !== query.q) {
    setPrevious(query.q);
    setTerm(query.q);
  }
  const update = useEffectEvent((q: string) => change({ q: q || null }));
  useEffect(() => {
    if (term.trim() === query.q) return;
    const timer = setTimeout(() => update(term.trim()), 240);
    return () => clearTimeout(timer);
  }, [term, query.q]);
  const [draft, setDraft] = useState<Change | null>(null);
  const write = (patch: Change) => {
    if (draft) setDraft({ ...draft, ...patch });
    else change(patch);
  };
  const value = (key: (typeof facets)[number]) => (draft && key in draft ? (draft[key] as string[]) : query[key]);
  const single = (key: "from" | "to" | "sort") =>
    draft && key in draft ? String(draft[key] ?? "") : (query[key] ?? "");
  const action = (k: (typeof facets)[number], v: string) =>
    k === "roles"
      ? v === "administrator" ? shellRole("administrator") : labels.role(v)
      : k === "actions"
        ? labels.action(v)
        : t((k === "results" ? "result." : "category.") + v);
  const filterLabel = { roles: "role", actions: "action", categories: "category", results: "result" };
  const count = facets.reduce((sum, key) => sum + query[key].length, 0) + Number(!!query.from || !!query.to);
  const active =
    count > 0 ||
    !!query.q ||
    query.sort !== "recent" ||
    !!(query.userId || query.organizationId || query.objectType || query.objectId);
  return (
    <MobileFilterDrawer
      scope="director-audit"
      count={count}
      search={<SearchInput value={term} onChange={setTerm} placeholder={t("filter.search")} className="admin-audit-search" />}
      onOpen={() => setDraft({})}
      onApply={() => {
        if (draft) change(draft);
        setDraft(null);
      }}
      onCancel={() => setDraft(null)}
      onReset={() =>
        setDraft({
          roles: [],
          actions: [],
          categories: [],
          results: [],
          from: null,
          to: null,
          sort: "recent",
          userId: null,
          organizationId: null,
          objectType: null,
          objectId: null,
        })
      }
    >
      {(field) => (
        <div className="flex flex-wrap items-center gap-2">
          {field}
          {/* `auditToolbar` прототипа: роль, тип события, статус — фильтра «Категория» нет (значение из адреса действует). */}
          {facets.filter((k) => k !== "categories").map((k) => {
            // Pack 1, item 9: codes with one meaning («Обновлён справочник», «Отказ в доступе») are one choice; choosing it
            // selects every code behind the label, so the list has no duplicates and the selection loses no events.
            // An old link to unattributed events stays removable; unknown is not a selectable staff role.
            const known = (choices?.[k] ?? []).filter(code => k !== "roles" || code !== "unknown");
            const codes = [...new Set([...known, ...value(k)])];
            const byLabel = new Map<string, string[]>();
            for (const code of codes) byLabel.set(action(k, code), [...(byLabel.get(action(k, code)) ?? []), code]);
            const lead = (code: string) => byLabel.get(action(k, code))![0]!;
            return (
              <Filter
                key={k}
                id={"director-audit-" + k}
                label={t("filter." + filterLabel[k])}
                options={[...byLabel].map(([label, group]) => ({ value: group[0]!, label }))}
                value={[...new Set(value(k).map(lead))]}
                onChange={(arr) => write({ [k]: [...new Set(arr.flatMap((v) => byLabel.get(action(k, String(v))) ?? [String(v)]))] })}
              />
            );
          })}
          <PeriodFilter
            scope="director-audit"
            value={{ from: single("from"), to: single("to") }}
            onChange={({ from, to }) => write({ from: from || null, to: to || null })}
          />
          <Choice
            id="director-audit-sort"
            ariaLabel={t("filter.sort")}
            iconSvg={<SortGlyph direction={single("sort") === "oldest" ? "asc" : "desc"} size={14} />}
            value={single("sort")}
            options={["recent", "oldest", "person", "object"].map((v) => ({ value: v, label: t("sort." + v) }))}
            onChange={(sort) => write({ sort: String(sort) })}
          />
          {/* B-29: a category arrives only from the address (the KPI «Запросы всех организаций»); it is shown as a chip with
              its own cross, which removes this condition only, so the selection is visible after a reload too. */}
          {value("categories").map((code) => (
            <button
              key={code}
              type="button"
              // The look of `F.chips` (`filter-chips.tsx`), which also brings its own reset: the toolbar keeps one global reset.
              className="selected-chip inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[7px] bg-primary-soft border border-primary-border text-primary text-xs font-medium"
              data-fa="remove-filter"
              data-fv={JSON.stringify(["director-audit", "categories", code])}
              aria-label={t("filter.removeCategory", { name: t("category." + code) })}
              onClick={() => write({ categories: value("categories").filter((other) => other !== code) })}
            >
              {t("filter.category")}: {t("category." + code)} <Icon name="x" />
            </button>
          ))}
          {mobileExport}
          {active && (
            <Button
              label={t("filter.reset")}
              small
              onClick={() => {
                setTerm("");
                reset();
              }}
            />
          )}
        </div>
      )}
    </MobileFilterDrawer>
  );
}
