import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { useLocaleSwitch } from "@/i18n/provider";
import { CurrentLanguageCode } from "@/portal/shell/language-menu";
import { LANGUAGE_ORDER, LANGUAGES } from "@/portal/shell/languages";
import { Icon } from "@/portal/ui/icon";

/**
 * Меню языка экрана входа — `languageControl`, обработчики `bindScreen` и `closeLanguages` прототипа.
 * Реестровое меню shadcn (Portal + Positioner) ломает `.shell-menu`, поэтому меню простое и управляемое,
 * как в оболочке; разметка — прототипа (без `.lang-opt` и кода языка в вариантах).
 */
export function AuthLanguage() {
  const t = useTranslations("portal.auth");
  const { locale, change } = useLocaleSwitch();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  // Открытие переводит фокус на текущий язык (`menu.querySelector('[aria-pressed="true"]').focus()`).
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
  }, [open]);

  // Escape внутри экрана закрывает меню с возвратом фокуса; щелчок вне `.auth-language` — без фокуса.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !(event.target instanceof Element) || !event.target.closest("#auth-screen")) return;
      setOpen(false);
      trigger.current?.focus();
    };
    const onClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".auth-language")) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick);
    };
  }, [open]);

  return (
    <div className="auth-language">
      <button
        ref={trigger}
        className="shell-language-trigger"
        data-auth-language-toggle=""
        aria-expanded={open}
        aria-controls="auth-languages"
        aria-label={t("lang")}
        onClick={() => setOpen((current) => !current)}
      >
        <Icon name="globe" />
        <span>
          <CurrentLanguageCode />
        </span>
        <Icon name="caret-down" />
      </button>
      <div id="auth-languages" className="shell-menu" hidden={!open} ref={menu}>
        {LANGUAGE_ORDER.map((id) => (
          <button
            key={id}
            type="button"
            className="shell-menu-option"
            lang={id}
            data-auth-lang={id}
            aria-pressed={id === locale}
            onClick={() => {
              if (id !== locale) void change(id);
              setOpen(false);
              trigger.current?.focus();
            }}
          >
            <span>{LANGUAGES[id].label}</span>
            {id === locale && <Icon name="check" />}
          </button>
        ))}
      </div>
    </div>
  );
}
