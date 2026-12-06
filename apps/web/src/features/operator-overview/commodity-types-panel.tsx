import { COMMODITY_GROUPS, type CatalogOverview } from "@imbc/contracts";
import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Button } from "@/portal/ui/button";
import { inputClass } from "@/portal/ui/field";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";
import { useSmallScreen } from "@/portal/ui/use-small-screen";

type Types = CatalogOverview["production"]["types"];
export function CommodityTypesPanel({
  rows,
  pending,
  error,
  selected,
  close,
  apply,
}: {
  pending: boolean;
  error: ReactNode;
  rows: Types;
  selected: string[];
  close: () => void;
  apply: (codes: string[], catalogue: boolean) => void;
}) {
  const t = useTranslations("portal.overview"),
    p = useTranslations("portal.overview.typePanel"),
    small = useSmallScreen(),
    locale = useLocale();
  const [draft, setDraft] = useState(selected),
    [group, setGroup] = useState(""),
    [query, setQuery] = useState("");
  const common = useTranslations("common");
  const ranked = [...rows].sort((a,b)=>b.count-a.count || a.label.localeCompare(b.label,locale) || a.code.localeCompare(b.code));
  const filtered = ranked.filter(
    (row) =>
      (!group || row.group === group) &&
      row.label.toLocaleLowerCase(locale).includes(query.trim().toLocaleLowerCase(locale)),
  );
  const maximum = Math.max(1, ...ranked.map((row) => row.count));
  const commit = (catalogue: boolean) => {
    apply(draft, catalogue);
    close();
  };
  return (
    <Panel
      open
      catalogue
      icon="squares-four"
      title={p("title", { n: rows.length })}
      dirty={false}
      onClose={close}
      footer={
        <div className="commodity-types-footer">
          <div className="commodity-types-footer-group">
            <span
              id="commodity-types-selected-count"
              className="text-xs font-medium text-slate-600 tabular-nums whitespace-nowrap"
              aria-live="polite"
            >
              {p("selected", { n: draft.length })}
            </span>
            <Button
              small
              data-fa="commodity-types-reset"
              label={t("reset")}
              disabled={!draft.length}
              onClick={() => setDraft([])}
            />
          </div>
          <div className="commodity-types-footer-group">
            <Button
              data-fa="commodity-types-apply"
              data-fv="overview"
              label={p("apply")}
              disabled={pending || !!error}
              onClick={() => commit(false)}
            />
            {/* B-17: на телефоне — короткое «В реестр» без стрелки в одну строку. */}
            <Button
              primary
              {...(small ? {} : { icon: "arrow-right" })}
              data-fa="commodity-types-apply"
              data-fv="catalogue"
              label={small ? p("openShort") : p("open")}
              disabled={pending || !!error}
              onClick={() => commit(true)}
            />
          </div>
        </div>
      }
    >
      {error ||
        (pending ? (
          <p role="status">{common("loading")}</p>
        ) : (
          <div className="commodity-types-dialogbody">
            <div className="relative">
              <Icon
                name="magnifying-glass"
                className="text-[16px] text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              />
              <input
                autoFocus
                id="commodity-types-search"
                type="search"
                className={inputClass + " pl-9"}
                aria-label={t("findType")}
                placeholder={p("placeholder")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div className="commodity-type-groups" role="group" aria-label={t("group")}>
              {["", ...COMMODITY_GROUPS].map((code) => (
                <button
                  type="button"
                  className="commodity-type-group"
                  key={code}
                  data-fa="commodity-types-group"
                  data-fv={code}
                  aria-pressed={group === code}
                  onClick={() => setGroup(code)}
                >
                  {code ? t("groupName", { group: code }) : p("all", { n: rows.length })}
                </button>
              ))}
            </div>
            <div className="flex items-center justify-between gap-3 text-xs text-slate-500">
              <span id="commodity-types-result-count" aria-live="polite">
                {p("found", { n: filtered.length, total: rows.length })}
              </span>
              <span>{p("companies")}</span>
            </div>
            <div id="commodity-types-list" className="commodity-types-list">
              {filtered.map(({ code, label, group, count }) => {
                const checked = draft.includes(code);
                return (
                  <button
                    key={code}
                    type="button"
                    className="commodity-type-item"
                    role="checkbox"
                    aria-checked={checked}
                    aria-label={label + ", " + p("companies") + ": " + count}
                    data-fa="commodity-types-toggle"
                    data-fv={code}
                    onClick={() =>
                      setDraft((items) =>
                        items.includes(code) ? items.filter((item) => item !== code) : [...items, code],
                      )
                    }
                  >
                    <div className="flex items-start justify-between gap-3 min-w-0">
                      <span className="flex items-start gap-2 min-w-0">
                        <span
                          className={
                            "w-4 h-4 mt-0.5 rounded-[4px] border flex items-center justify-center shrink-0 " +
                            (checked ? "bg-primary border-primary text-white" : "bg-white border-slate-300")
                          }
                          aria-hidden="true"
                        >
                          {checked && <Icon name="check" className="text-[11px]" />}
                        </span>
                        <span className="min-w-0">
                          <span className="commodity-type-name block">{label}</span>
                          <span className="block text-[11px] text-slate-500 mt-1">
                            {group ? t("groupName", { group }) : "—"}
                          </span>
                        </span>
                      </span>
                      <span className="font-semibold text-[13px] text-slate-900 tabular-nums shrink-0">{count}</span>
                    </div>
                    <span className="commodity-type-track">
                      <span
                        className="block h-full rounded-full"
                        style={{
                          width: (count / maximum) * 100 + "%",
                          background: group
                            ? { A: "#2563eb", B: "#7c3aed", C: "#0ea5e9", D: "#f59e0b", E: "#10b981" }[group]
                            : "var(--primary)",
                        }}
                      />
                    </span>
                  </button>
                );
              })}
              {!filtered.length && (
                <div className="commodity-types-empty">
                  {p("empty")}
                  <br />
                  <span className="text-xs">{p("emptyHint")}</span>
                </div>
              )}
            </div>
          </div>
        ))}
    </Panel>
  );
}
