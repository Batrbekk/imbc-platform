import { LEGAL_PLACEHOLDER_MARKER, legalTextForLocale } from "@imbc/contracts";
import { cloneElement, type MouseEvent, type ReactElement, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";

/**
 * Текст соглашения перед галочкой формы регистрации (MAN-01): условия платформы, политика персональных
 * данных, NDA. Текст — обычный, абзацы разделены пустой строкой; HTML не разбирается. Временный текст
 * (начинается с LEGAL_PLACEHOLDER_MARKER) помечен «Заглушка», чтобы его не приняли за юридический.
 * Окно — `Panel` дизайна: ловушка фокуса, Escape и подложка закрывают, фокус возвращается на кнопку-триггер.
 */
export function LegalDialog({
  title,
  body,
  trigger,
}: {
  title: string;
  body: string;
  trigger: ReactElement<{ onClick?: (event: MouseEvent) => void }>;
}) {
  const t = useTranslations("legal");
  const [open, setOpen] = useState(false);
  // P1-№5: the trilingual temporary NDA is shown in the current language only; its paragraph itself says it is
  // temporary, so the «Заглушка» badge stays only for a placeholder in one language.
  const text = legalTextForLocale(body, useLocale() as "kk" | "ru" | "en");
  return (
    <>
      {cloneElement(trigger, {
        onClick: (event: MouseEvent) => {
          trigger.props.onClick?.(event);
          setOpen(true);
        },
      })}
      {/* Подпись кнопки закрытия — из словаря `legal` (LANG-01), как у прежнего диалога. */}
      <Panel
        open={open}
        title={title}
        onClose={() => setOpen(false)}
        dirty={false}
        footer={<Button label={t("close")} data-fa="close-panel" />}
      >
        {text === body && LEGAL_PLACEHOLDER_MARKER.test(body.trimStart()) && <Badge label={t("placeholder")} tone="warning" />}
        {/* Длинный текст прокручивается и с клавиатуры: область в порядке Tab, названа заголовком окна. */}
        <div
          role="document"
          aria-label={title}
          tabIndex={0}
          className="whitespace-pre-line break-words leading-relaxed"
        >
          {text}
        </div>
      </Panel>
    </>
  );
}
