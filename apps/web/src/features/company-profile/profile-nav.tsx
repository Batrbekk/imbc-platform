import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";

import { PROFILE_TABS, type ProfileTab } from "./profile-data";

/**
 * `profileTabLinks` прототипа: якорная навигация по разделам профиля. Ссылки ведут на `#sec-{tab}`, но щелчок
 * прокручивает страницу и адрес не меняет (`onSelect`); в липкой панели — та же навигация (`compact`).
 * Компонент реестра shadcn (Tabs) рисует `role="tablist"` вместо ссылок с `aria-current`, поэтому не взят.
 */
export function ProfileNav({
  tabs = PROFILE_TABS,
  active,
  counts,
  compact = false,
  onSelect,
}: {
  tabs?: readonly ProfileTab[];
  active: ProfileTab;
  counts: Partial<Record<ProfileTab, number>>;
  compact?: boolean;
  onSelect(tab: ProfileTab): void;
}) {
  const t = useTranslations("portal.company");
  const format = useFormat();
  return (
    <nav
      className={compact ? "profile-tabs profile-sticky-tabs" : "profile-tabs"}
      data-profile-tabs={compact ? "compact" : "main"}
      aria-label={t("sections")}
    >
      {tabs.map((tab, index) => {
        const label = t(`tab.${tab}`);
        const count = counts[tab];
        return (
          <a
            key={tab}
            href={`#sec-${tab}`}
            id={`${compact ? "profile-sticky-tab-" : "profile-tab-"}${index}`}
            data-profile-tab={tab}
            data-fa="profile-anchor"
            data-fv={tab}
            aria-current={active === tab ? "location" : undefined}
            onClick={(event) => {
              event.preventDefault();
              onSelect(tab);
            }}
          >
            <span>{count === undefined ? label : t("tabCount", { label, count: format.number(count) })}</span>
          </a>
        );
      })}
    </nav>
  );
}
