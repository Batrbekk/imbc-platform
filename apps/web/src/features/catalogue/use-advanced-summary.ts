// Сводка расширенных фильтров для `title` кнопки «Ещё фильтры» (`catalogueMoreButton`, shared-views.js:3085-3113).
import { useTranslations } from "use-intl";

import type { CatalogueFilters } from "@/lib/catalog-params";
import { usePortalFormat } from "@/portal/ui/use-portal-format";

import { cooperationOf, legacyUpdateStatus } from "./catalogue-filters";

/** `label: значение` для каждого заданного расширенного ключа — `title` кнопки «Ещё фильтры» (`catalogueMoreButton`). */
export function useAdvancedSummary(filters: CatalogueFilters): string {
  const activity = useTranslations("privateWork");
  const portal = useTranslations("portal.catalogue");
  const t = useTranslations("catalog.filters");
  const status = useTranslations("catalog.status");
  const format = usePortalFormat();
  const line = (label: string, value: string) => portal("selectionChip", { label, value });
  const parts: string[] = [];
  if (filters.tnved) parts.push(line(portal("tnvedPrefix"), filters.tnved));
  if (filters.kpved) parts.push(line(portal("kpvedPrefix"), filters.kpved));
  if (filters.oked.length) parts.push(line(t("oked"), filters.oked.join(", ")));
  if (filters.work?.length) parts.push(line(activity("section"), filters.work.map(k => activity(`title.${k === "notes" ? "note" : k === "visits" ? "visit" : k}`)).join(", ")));
  const cooperation = cooperationOf(filters.worksWith);
  if (filters.worksWith.length)
    parts.push(
      cooperation === "has"
        ? line(portal("cooperation"), portal("cooperationHas"))
        : cooperation === "no"
          ? line(portal("cooperation"), portal("cooperationNo"))
          : line(t("worksWith"), filters.worksWith.map((count) => t("worksWithValue", { count: format.number(Number(count)) })).join(", ")),
    );
  if (filters.headcountMin !== null) parts.push(line(t("headcountMin"), format.number(filters.headcountMin)));
  if (filters.headcountMax !== null) parts.push(line(portal("headcountMax"), format.number(filters.headcountMax)));
  if (filters.certValidUntil) parts.push(line(portal("certificateUntil"), format.date(filters.certValidUntil)));
  if (filters.certAnyStatus) parts.push(t("certAnyStatus"));
  if (filters.unifiedRegister !== null)
    parts.push(line(portal("unifiedRegister"), portal(filters.unifiedRegister ? "unifiedIn" : "unifiedNo")));
  if (filters.verifiedFrom && filters.verifiedFrom === filters.verifiedTo)
    parts.push(line(portal("verifiedOn"), format.date(filters.verifiedFrom)));
  else {
    if (filters.verifiedFrom) parts.push(line(t("verifiedFrom"), format.date(filters.verifiedFrom)));
    if (filters.verifiedTo) parts.push(line(t("verifiedTo"), format.date(filters.verifiedTo)));
  }
  if (filters.adata) parts.push(line(portal("adata"), portal(filters.adata === "yes" ? "adataYes" : "adataNo")));
  if (filters.eondiris) parts.push(line(portal("eondiris"), portal(filters.eondiris === "yes" ? "eondirisYes" : "eondirisNo")));
  // P2-09: положение «Показать неактивные» — не дополнительный фильтр; в сводке только набор старой ссылки.
  if (legacyUpdateStatus(filters.updateStatus))
    parts.push(line(t("updateStatus"), filters.updateStatus.map((value) => status(value)).join(", ")));
  return parts.join(", ");
}
