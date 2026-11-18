import { UPDATE_STATUSES } from "@imbc/contracts";
import { ChevronDownIcon } from "lucide-react";
import type { inferParserType } from "nuqs";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFormat } from "@/i18n/format";
import { catalogParsers } from "@/lib/catalog-params";

import { CatalogDictionaryPick, MultiPick } from "./catalog-pickers";
import type { CatalogAuthority } from "@/features/catalog-downloads/session-proof";

type Filters = inferParserType<typeof catalogParsers>;
type Patch = Partial<Filters>;

export function CatalogAdvancedFilters({
  authority,
  filters,
  set,
  setText,
}: {
  authority: CatalogAuthority;
  filters: Filters;
  set: (patch: Patch) => unknown;
  setText: (patch: Patch) => unknown;
}) {
  const t = useTranslations("catalog.filters");
  const catalog = useTranslations("catalog");
  const format = useFormat();
  const panelId = useId();
  const certId = useId();
  const [opened, setOpened] = useState<boolean | null>(null);
  // A copied URL with advanced filters shows those values on entry.
  const active = !!(
    filters.kpved ||
    filters.oked.length ||
    filters.worksWith.length ||
    filters.headcountMin !== null ||
    filters.headcountMax !== null ||
    filters.certValidUntil ||
    filters.certAnyStatus ||
    filters.verifiedFrom ||
    filters.verifiedTo ||
    filters.updateStatus.length
  );
  const open = opened ?? active;
  const members = ["0", "1", "2", "3"] as const;
  return (
    <div className="flex flex-col items-start gap-2">
      <Button variant="outline" aria-expanded={open} aria-controls={panelId} onClick={() => setOpened(!open)}>
        {t("advanced")}
        <ChevronDownIcon className={open ? "rotate-180" : undefined} />
      </Button>
      <div id={panelId} hidden={!open} className="w-full">
        {open && (
          <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2 lg:grid-cols-4">
            <FilterField
              label={t("kpved")}
              value={filters.kpved}
              inputMode="decimal"
              maxLength={12}
              onChange={(kpved) => setText({ kpved: kpved.replace(/[^\d.]/g, "") })}
            />
            <FilterField
              type="number"
              label={t("headcountMin")}
              value={filters.headcountMin ?? ""}
              onChange={(value) => setText({ headcountMin: value === "" ? null : Number(value) })}
            />
            <FilterField
              type="number"
              label={t("headcountMax")}
              value={filters.headcountMax ?? ""}
              onChange={(value) => setText({ headcountMax: value === "" ? null : Number(value) })}
            />
            <FilterField
              type="date"
              label={t("certValidUntil")}
              value={filters.certValidUntil}
              onChange={(certValidUntil) => set({ certValidUntil })}
            />
            <FilterField
              type="date"
              label={t("verifiedFrom")}
              value={filters.verifiedFrom}
              onChange={(verifiedFrom) => set({ verifiedFrom })}
            />
            <FilterField
              type="date"
              label={t("verifiedTo")}
              value={filters.verifiedTo}
              onChange={(verifiedTo) => set({ verifiedTo })}
            />
            <div className="self-end">
              <CatalogDictionaryPick
                authority={authority}
                kind="oked"
                label={t("oked")}
                value={filters.oked}
                onChange={(oked) => set({ oked })}
              />
            </div>
            <div className="self-end">
              <MultiPick
                label={t("worksWith")}
                value={filters.worksWith}
                options={members.map((value) => ({
                  value,
                  label: t("worksWithValue", { count: format.number(Number(value)) }),
                }))}
                onChange={(values) => set({ worksWith: members.filter((value) => values.includes(value)) })}
              />
            </div>
            <div>
              <MultiPick
                label={t("updateStatus")}
                value={filters.updateStatus}
                options={UPDATE_STATUSES.map((value) => ({ value, label: catalog(`status.${value}`) }))}
                onChange={(values) => set({ updateStatus: UPDATE_STATUSES.filter((value) => values.includes(value)) })}
              />
            </div>
            <div className="flex items-center gap-2 sm:col-span-2">
              <Checkbox
                id={certId}
                checked={filters.certAnyStatus === true}
                onCheckedChange={(checked) => set({ certAnyStatus: checked ? true : null })}
              />
              <Label htmlFor={certId}>{t("certAnyStatus")}</Label>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function FilterField({
  label,
  value,
  onChange,
  type = "text",
  inputMode,
  maxLength,
}: {
  label: string;
  value: string | number;
  onChange: (value: string) => void;
  type?: "text" | "number" | "date";
  inputMode?: "decimal";
  maxLength?: number;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type={type}
        inputMode={inputMode}
        maxLength={maxLength}
        value={value}
        min={type === "number" ? 0 : undefined}
        step={type === "number" ? 1 : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
