import type { UpdateStatus } from "@imbc/contracts";
import { useTranslations } from "use-intl";

import { Badge } from "@/portal/ui/badge";

/**
 * Плашка актуальности (UPD-04, UPD-06) по статусу: общая для таблицы каталога и шапки профиля компании.
 * «Без ответа» — отдельная подпись ради UPD-06 (прототип пишет «Требуется обновление» и для неё).
 */
export function FreshnessStatusBadge({ status }: { status: UpdateStatus }) {
  const t = useTranslations("portal.catalogue");
  const label = { active: t("freshActive"), outdated: t("freshOutdated"), unresponsive: t("freshUnresponsive") }[status];
  return <Badge label={label} tone={status === "active" ? "success" : "warning"} />;
}
