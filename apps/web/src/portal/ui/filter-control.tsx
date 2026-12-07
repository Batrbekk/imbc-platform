import { type ButtonHTMLAttributes, type Ref, useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { syncClippedTitle } from "./clipped-title";
import { Icon } from "./icon";

/** `F.chevronSvg`. */
export function Chevron({ size = 14 }: { size?: number }) {
  return (
    <svg className="filter-chevron" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** `F.filterSummary`. */
export function FilterSummary({ label, labels = [] }: { label: string; labels?: string[] }) {
  const t = useTranslations("portal.ui");
  return (
    <div className="faceted-popover-summary filter-popover-summary">
      <strong>{label}</strong>
      <p>{labels.length ? t("selected", { values: labels.join(", ") }) : t("allValues")}</p>
    </div>
  );
}

/** `F.filterControl`: кнопка фильтра со сводкой выбранного и кнопкой очистки. */
export function FilterControl({
  label,
  labels,
  fa,
  fv,
  trigger,
  triggerRef,
  clearFa,
  onClear,
  idleText,
  idleLabel,
  clearable,
}: {
  label: string;
  labels: string[];
  fa: string;
  fv: string;
  trigger: ButtonHTMLAttributes<HTMLButtonElement>;
  triggerRef?: Ref<HTMLButtonElement>;
  clearFa: string;
  onClear: () => void;
  idleText?: string;
  idleLabel?: string;
  /**
   * Крестик очистки на самой кнопке. По умолчанию — только в формах диалогов (подписка, выгрузка): там это
   * единственная очистка одного условия. В тулбаре списка его нет (C-32, SYS-05): выбранное снимается крестиком
   * своего чипа под тулбаром или общим «Сбросить».
   */
  clearable?: boolean;
}) {
  const t = useTranslations("portal.ui");
  const root = useRef<HTMLDivElement>(null);
  const [inDialog, setInDialog] = useState(false);
  useLayoutEffect(() => setInDialog(Boolean(root.current?.closest('[role="dialog"], [role="alertdialog"]'))), []);
  const showClear = clearable ?? inDialog;
  const n = labels.length;
  const text = n === 1 ? labels[0] : n > 1 ? label : idleText || idleLabel || label;
  const summary = n ? `${label}: ${labels.join(", ")}` : idleLabel || label;
  const clear = t("resetFilter", { name: label });
  return (
    <div ref={root} className="filter-control" data-filter-active={String(n > 0)}>
      <button
        {...trigger}
        ref={triggerRef}
        type="button"
        className="filter-btn filter-selection-trigger"
        data-fa={fa}
        data-fv={fv}
        aria-label={summary}
        onPointerEnter={(event) => {
          syncClippedTitle(event.currentTarget, summary);
          trigger.onPointerEnter?.(event);
        }}
      >
        <span data-choice-label="" className="filter-selection-label">
          {text}
        </span>
        {n > 1 ? <span className="filter-count-badge">{n}</span> : null}
        <Chevron />
      </button>
      {n && showClear ? (
        <button
          type="button"
          className="filter-clear"
          data-fa={clearFa}
          data-fv={fv}
          title={clear}
          aria-label={clear}
          onClick={onClear}
        >
          <Icon name="x" />
        </button>
      ) : null}
    </div>
  );
}
