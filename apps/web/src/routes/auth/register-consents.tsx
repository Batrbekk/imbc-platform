import { useTranslations } from "use-intl";

import { AuthAgree } from "@/portal/auth/auth-parts";

import { LegalDialog } from "./legal-dialog";

/**
 * Одно согласие: галочка с подписью (`AuthAgree` — `label.auth-agree` из `register` прототипа), пояснение, ошибка
 * и кнопка «Прочитать» с текстом в диалоге. Кнопка стоит в одной строке с подписью (wave 2 дизайнера 04.12.2026, Auth),
 * вне label: щелчок по ней открывает текст и не ставит галочку. Это `button.auth-link` — тот же вид, что у встроенных
 * ссылок карточки.
 */
export function Consent({
  name,
  label,
  hint,
  checked,
  onCheckedChange,
  error,
  legalText,
}: {
  name: string;
  label: string;
  hint?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  error?: string | false;
  legalText: { title: string; body: string };
}) {
  const t = useTranslations("register");
  return (
    <AuthAgree
      name={name}
      hint={hint}
      checked={checked}
      onChange={(event) => onCheckedChange(event.target.checked)}
      error={error || undefined}
      action={
        <LegalDialog
          title={legalText.title}
          body={legalText.body}
          trigger={
            <button
              type="button"
              className="auth-link auth-consent-read"
              // Имя для программ чтения называет, что открывается; видимое «Прочитать» в нём есть.
              aria-label={t("readDocument", { title: legalText.title })}
            >
              {t("read")}
            </button>
          }
        />
      }
    >
      {label}<span aria-hidden="true" className="auth-required-mark" />
    </AuthAgree>
  );
}
