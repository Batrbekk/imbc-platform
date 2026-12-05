import { LEGAL_PLACEHOLDER_MARKER, legalTextForLocale } from "@imbc/contracts";
import { useId, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";

import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { EmptyState } from "@/portal/ui/empty-state";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";

import "./manufacturer-portal.css";

/**
 * Шаг NDA перед прогнозом спроса и STR/KTRE (FC-01, FC-02). Отдельного экрана NDA в прототипе нет, поэтому страница
 * остаётся в вёрстке прототипа: под заголовком раздела — карточка таблицы (`imbc-card mfr-dev-table-card`) с пустым
 * состоянием `F.empty` и кнопкой «Открыть соглашение»; текст соглашения, флажок и принятие — в боковой панели
 * `F.panel`, как просмотр STR/KTRE (PD:209). Временный текст соглашения (стенд) помечен «Заглушка» и принимается
 * так же, как на первом входе (FC-02). После принятия раздел показывает данные, как в прототипе.
 */
export function ManufacturerNdaCard({
  heading,
  lockedTitle,
  lockedText,
  title,
  description,
  body,
  accepted,
  checked,
  busy,
  tick,
  submitLabel,
  onTick,
  onSubmit,
  notice,
  error,
}: {
  /** Заголовок карточки раздела, как у таблицы в прототипе («Позиции прогноза», «STR и KTRE»). */
  heading: string;
  lockedTitle: string;
  lockedText: string;
  title: string;
  description?: string;
  body: string;
  accepted: boolean;
  checked: boolean;
  busy: boolean;
  tick: string;
  submitLabel: string;
  onTick(value: boolean): void;
  onSubmit(): void;
  notice?: ReactNode;
  error?: ReactNode;
}) {
  const legal = useTranslations("legal");
  const t = useTranslations("manufacturerNda");
  const locale = useLocale();
  const ui = useTranslations("portal.ui");
  const titleId = useId();
  const checkbox = useId();
  // После смены версии (409) карточка монтируется заново: панель сразу открыта с пояснением.
  const [open, setOpen] = useState(Boolean(notice || error));
  // P1-№5: the trilingual temporary NDA in the current language only (its paragraph says it is temporary).
  const text = legalTextForLocale(body, locale as "kk" | "ru" | "en");
  const placeholder = text === body && LEGAL_PLACEHOLDER_MARKER.test(body.trimStart());
  return (
    <>
      <section className="imbc-card mfr-dev-table-card mfr-nda-card" aria-labelledby={titleId} data-manufacturer-nda="">
        <header className="mfr-dev-table-head">
          <h2 id={titleId} className="section-title">{heading}</h2>
        </header>
        <EmptyState
          icon="lock-simple"
          title={lockedTitle}
          subtitle={lockedText}
          action={<Button primary icon="file-text" label={t("open")} onClick={() => setOpen(true)} />}
        />
        {notice && !open ? <p className="mfr-dev-note" role="status"><Icon name="info" /><span>{notice}</span></p> : null}
      </section>
      <Panel
        open={open}
        title={title}
        icon="file-text"
        kind="mfr-nda"
        dirty={false}
        onClose={() => setOpen(false)}
        footer={
          <>
            <Button label={ui("close")} data-fa="close-panel" />
            <Button primary label={submitLabel} disabled={busy || (!accepted && !checked)} onClick={() => {
              if (!busy && (accepted || checked)) onSubmit();
            }} />
          </>
        }
      >
        <div className="mfr-nda-body">
          {placeholder ? <div><Badge label={legal("placeholder")} tone="warning" /></div> : null}
          {description ? <p className="section-subtitle">{description}</p> : null}
          {notice ? <p className="mfr-dev-note" role="status"><Icon name="info" /><span>{notice}</span></p> : null}
          <div className="mfr-nda-text thin-scroll" role="document" aria-label={title} tabIndex={0}>{text}</div>
          {!accepted ? (
            <label htmlFor={checkbox} className="mfr-check">
              <input
                type="checkbox"
                id={checkbox}
                checked={checked}
                disabled={busy}
                onChange={(event) => onTick(event.target.checked)}
              />
              <span>{tick}</span>
            </label>
          ) : null}
          {error ? <p className="mfr-nda-error" role="alert">{error}</p> : null}
        </div>
      </Panel>
    </>
  );
}
