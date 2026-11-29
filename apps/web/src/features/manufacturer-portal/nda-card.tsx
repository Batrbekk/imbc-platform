import { LEGAL_PLACEHOLDER_MARKER } from "@imbc/contracts";
import { useId, type ReactNode } from "react";
import { useTranslations } from "use-intl";

import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";

import "./manufacturer-portal.css";

/**
 * Шаг NDA перед прогнозом спроса и STR/KTRE (FC-01, FC-02). Отдельного экрана NDA в прототипе нет, поэтому шаг
 * оформлен карточкой кабинета производителя (`imbc-card` + `mfr-dev-table-head`, как блоки «Развития»), а флажок —
 * как флажок точности в панели отправки профиля (`js/roles/manufacturer.js`, `manufacturer-accuracy`).
 * Временный текст соглашения (стенд) помечен «Заглушка», как на первом входе, и принимается так же (FC-02).
 */
export function ManufacturerNdaCard({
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
  const titleId = useId();
  const checkbox = useId();
  return (
    <section className="imbc-card mfr-nda-card" aria-labelledby={titleId} data-manufacturer-nda="">
      <header className="mfr-dev-table-head">
        <h2 id={titleId} className="section-title">{title}</h2>
        {LEGAL_PLACEHOLDER_MARKER.test(body.trimStart()) ? <Badge label={legal("placeholder")} tone="warning" /> : null}
      </header>
      <form
        className="mfr-nda-body"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && (accepted || checked)) onSubmit();
        }}
      >
        {description ? <p className="section-subtitle">{description}</p> : null}
        {notice ? <p className="mfr-dev-note" role="status"><Icon name="info" /><span>{notice}</span></p> : null}
        <div className="mfr-nda-text thin-scroll" role="document" aria-labelledby={titleId} tabIndex={0}>{body}</div>
        {!accepted ? (
          <label htmlFor={checkbox} className="flex items-start gap-2 text-sm font-medium text-slate-900">
            <input
              type="checkbox"
              id={checkbox}
              className="accent-primary"
              checked={checked}
              disabled={busy}
              onChange={(event) => onTick(event.target.checked)}
            />
            <span>{tick}</span>
          </label>
        ) : null}
        {error ? <p className="mfr-nda-error" role="alert">{error}</p> : null}
        <div>
          <Button type="submit" primary label={submitLabel} disabled={busy || (!accepted && !checked)} />
        </div>
      </form>
    </section>
  );
}
