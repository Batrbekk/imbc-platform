import type { ReactNode } from "react";
import { useTranslations } from "use-intl";

import { Icon } from "./icon";
import { ResetButton } from "./filter-chips";

/** `F.empty`: значок, заголовок, пояснение и необязательное действие. */
export function EmptyState({
  title,
  subtitle = "",
  action,
  icon = "tray",
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  /** Значок пустого состояния; в прототипе `tray`. */
  icon?: string;
}) {
  return (
    <div className="empty-state px-6 py-12 text-center">
      <div className="text-3xl text-slate-400 mb-3">
        <Icon name={icon} />
      </div>
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      <p className="text-xs text-slate-500 mt-2">{subtitle}</p>
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}

/** `F.emptyFiltered`: «ничего не найдено» с кнопкой «Сбросить фильтры» (`F.resetButton`). */
export function EmptyFiltered({
  scope = "",
  title,
  subtitle,
  onReset,
}: {
  scope?: string;
  title?: ReactNode;
  subtitle?: ReactNode;
  onReset: () => void;
}) {
  const t = useTranslations("portal.ui");
  return (
    <EmptyState
      title={title ?? t("nothingFound")}
      subtitle={subtitle ?? t("changeSearch")}
      action={<ResetButton scope={scope} label={t("resetFilters")} onReset={onReset} />}
    />
  );
}
