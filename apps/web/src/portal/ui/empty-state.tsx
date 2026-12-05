import type { ReactNode } from "react";
import { useTranslations } from "use-intl";

import { Icon } from "./icon";
import { ResetButton } from "./filter-chips";

/**
 * `F.empty`: значок, заголовок, пояснение и необязательное действие.
 *
 * `variant="inline"` (P2-16, QA 02.12.2026) — пустое состояние внутри карточки рядом с другими карточками: без
 * значка, текстом и отступами строки карточки (`.sme-empty` прототипа: 14 × 20 px, приглушённый текст), чтобы
 * соседние пустые карточки («Ближайшие задачи» и «Свежие запросы», «Записи AGAR и CDP» и «История
 * подтверждений», ключи API) выглядели одинаково.
 *
 * P1-№8 (пакет дизайнера №1, 06.12.2026): у полного варианта значок обязателен и означает раздел — документы, новости,
 * справку, организации, задачи. Общий значок прототипа `tray` («гора/фото» в замечаниях) больше не подставляется.
 */
export function EmptyState({
  title,
  subtitle = "",
  action,
  icon,
  variant = "default",
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
} & (
  | {
      /** Значок Phosphor раздела (`newspaper`, `files`, `question`, …): не общий `tray`. */
      icon: string;
      variant?: "default";
    }
  | { icon?: never; variant: "inline" }
)) {
  if (variant === "inline")
    return (
      <div className="empty-state empty-state--inline px-5 py-3.5 text-left">
        <p className="text-[13px] font-medium leading-5 text-slate-600">{title}</p>
        {subtitle ? <p className="mt-1 text-xs leading-5 text-slate-500">{subtitle}</p> : null}
        {action ? <div className="mt-3 flex">{action}</div> : null}
      </div>
    );
  return (
    <div className="empty-state px-6 py-12 text-center">
      <div className="text-3xl text-slate-400 mb-3">
        <Icon name={icon ?? "tray"} />
      </div>
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      <p className="text-xs text-slate-500 mt-2">{subtitle}</p>
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}

/**
 * `F.emptyFiltered`: «ничего не найдено» по заданным условиям; значок — поиск.
 *
 * C-32 (SYS-05): у реестра один общий сброс — в тулбаре (`InlineReset`). Если он там есть, `onReset` не передают, и
 * пустое состояние только поясняет, как изменить запрос. Кнопка «Сбросить фильтры» здесь — для списков без тулбара.
 */
export function EmptyFiltered({
  scope = "",
  title,
  subtitle,
  icon = "magnifying-glass",
  onReset,
}: {
  scope?: string;
  title?: ReactNode;
  subtitle?: ReactNode;
  icon?: string;
  onReset?: () => void;
}) {
  const t = useTranslations("portal.ui");
  return (
    <EmptyState
      icon={icon}
      title={title ?? t("nothingFound")}
      subtitle={subtitle ?? t("changeSearch")}
      action={onReset ? <ResetButton scope={scope} label={t("resetFilters")} onReset={onReset} /> : undefined}
    />
  );
}
