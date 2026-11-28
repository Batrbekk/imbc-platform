// Чипы значений, которые не помещаются в селект дизайна: `catalogueSelectionChips` (shared-views.js:3217-3231).
// В дизайне «Сертификат» и «Уровень» — селекты с одним значением; старые ссылки могут нести несколько (OPR-02),
// и каждое такое значение остаётся видимым и снимается отдельно.
import { useTranslations } from "use-intl";

import type { CatalogueFilters } from "@/lib/catalog-params";
import { Icon } from "@/portal/ui/icon";

import type { CatalogueLabels } from "./catalogue-labels";

export type ExtraChipKey = "cert" | "tier";

export function CatalogueChips({
  filters,
  labels,
  onRemove,
}: {
  filters: Pick<CatalogueFilters, "cert" | "tier">;
  labels: Pick<CatalogueLabels, "certificate">;
  onRemove: (key: ExtraChipKey, value: string) => void;
}) {
  const t = useTranslations("portal.catalogue");
  const chips: { key: ExtraChipKey; value: string; label: string }[] = [];
  if (filters.cert.length > 1)
    for (const code of filters.cert)
      chips.push({ key: "cert", value: code, label: t("selectionChip", { label: t("certificate"), value: labels.certificate(code) }) });
  if (filters.tier.length > 1)
    for (const tier of filters.tier)
      chips.push({ key: "tier", value: tier, label: t("selectionChip", { label: t("tierLabel"), value: t(`tier.${tier}`) }) });
  if (!chips.length) return null;
  return (
    <div className="catalogue-selection-chips">
      {chips.map((chip) => (
        <button
          key={`${chip.key}\u0000${chip.value}`}
          type="button"
          className="catalogue-extra-condition"
          data-fa="catalogue-clear-extra"
          data-fv={JSON.stringify([chip.key, chip.value])}
          aria-label={t("removeChip", { label: chip.label })}
          onClick={() => onRemove(chip.key, chip.value)}
        >
          {chip.label}
          <Icon name="x" />
        </button>
      ))}
    </div>
  );
}
