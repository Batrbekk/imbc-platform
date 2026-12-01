import { useEffect, useRef } from "react";
import { useTranslations } from "use-intl";

import { useLocaleSwitch } from "@/i18n/provider";
import { Icon } from "@/portal/ui/icon";

import { LANGUAGES, LANGUAGE_ORDER as ORDER } from "./languages";

/** Код текущего языка — `#current-lang-label` и `#mobile-current-language` прототипа. */
export function CurrentLanguageCode() {
  return LANGUAGES[useLocaleSwitch().locale].code;
}

/**
 * Варианты языка — `languageOptions` прототипа без кода языка; одни и те же в меню шапки и в мобильном листе.
 * Язык меняется на месте: адрес и состояние страницы сохраняются (LANG-01); `onSelect` закрывает меню.
 */
export function LanguageOptions({ onSelect }: { onSelect: () => void }) {
  const { locale, change } = useLocaleSwitch();
  return ORDER.map((id) => {
    const active = id === locale;
    return (
      <button
        key={id}
        className="shell-menu-option lang-opt"
        type="button"
        data-lang={id}
        lang={id}
        aria-pressed={active}
        onClick={() => {
          if (id !== locale) void change(id);
          onSelect();
        }}
      >
        {/* Только название языка: сокращение (ҚАЗ, РУС, ENG) остаётся в кнопке шапки; в списке оно сдвигало
            галочку и ломало строку на телефоне (решение владельца 01.12.2026). */}
        <span>{LANGUAGES[id].label}</span>
        {active && <Icon name="check" />}
      </button>
    );
  });
}

/**
 * Меню языка в шапке (`.shell-language-control`). Открытие, Escape и щелчок вне меню — в оболочке
 * (`useShellMenus`), как `closeMenus` прототипа; здесь — разметка и фокус.
 */
export function LanguageMenu({ open, onToggle, onClose }: { open: boolean; onToggle: () => void; onClose: () => void }) {
  const t = useTranslations("portal.shell");
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) panel.current?.querySelector<HTMLElement>('[aria-pressed="true"], button')?.focus({ preventScroll: true });
  }, [open]);

  return (
    <div className="shell-language-control shell-desktop-settings">
      <button
        type="button"
        id="lang-trigger-btn"
        className="shell-language-trigger"
        aria-controls="lang-menu"
        aria-expanded={open}
        aria-label={t("language")}
        ref={trigger}
        onClick={() => {
          onToggle();
          if (open) trigger.current?.focus({ preventScroll: true });
        }}
      >
        <Icon name="globe" />
        <span id="current-lang-label">
          <CurrentLanguageCode />
        </span>
        <Icon name="caret-down" />
      </button>
      <div id="lang-menu" className="shell-menu" hidden={!open} ref={panel}>
        <LanguageOptions
          onSelect={() => {
            onClose();
            trigger.current?.focus();
          }}
        />
      </div>
    </div>
  );
}
