import { type ReactNode, type SyntheticEvent, useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "use-intl";

import { Button, GhostButton } from "./button";
import { DiscardConfirmation } from "./discard-confirmation";
import { Icon } from "./icon";
import { PanelDirtyContext } from "./panel-dirty";
import { overlayRoot } from "./panel-stack";
import { usePanelSlot } from "./use-panel-stack";

const FOCUSABLE = "button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),a[href],summary";
const CLOSE_ACTIONS = '[data-fa="close-panel"],[data-fa="panel-close"]';

export type PanelProps = {
  open: boolean;
  title: string;
  subtitle?: string;
  /** Вызывается, когда закрытие подтверждено (сразу, если правок нет). */
  onClose: () => void;
  /**
   * Есть несохранённые правки. Если задано (true или false) — решает оно, в том числе без `<form>`
   * (отступление от `F.closePanel`, где нужна форма). Если нет — ввод в форме внутри панели, выбор в `Choice`
   * и смена фильтров внутри формы (`usePanelDirty`) считаются правкой (`F.markPanelDirty`); признак
   * сбрасывается при каждом открытии.
   */
  dirty?: boolean;
  /** Кнопки подвала; по умолчанию «Закрыть». Кнопка с `data-fa="close-panel"` закрывает панель. */
  footer?: ReactNode;
  children: ReactNode;
  catalogue?: boolean;
  /**
   * B-32 (SYS-06): простое окно — короткая форма в одну колонку или подтверждение. Ширина 520 px (правило 480–560 px)
   * вместо общих 640 px окна просмотра; подвал тот же: «Отмена» слева, первичное действие справа.
   */
  simple?: boolean;
  subscription?: boolean;
  profile?: boolean;
  kind?: string;
  alert?: boolean;
  icon?: string;
  eyebrow?: ReactNode;
  conversationId?: string;
};

/**
 * `F.panel`: `.final-backdrop > section.final-dialog` в `#final-overlay` с шапкой, телом и подвалом.
 * Защита от потери правок — `F.closePanel`; фокус возвращается на открывший элемент, прокрутка страницы
 * блокируется на время показа. Диалог shadcn здесь не подходит: Portal/Backdrop/Popup Base UI оборачивают
 * окно своими элементами, а CSS прототипа ждёт `#final-overlay > .final-backdrop > .final-dialog`.
 */
export function Panel({ open, ...props }: PanelProps) {
  return open ? <PanelDialog {...props} /> : null;
}

function PanelDialog({
  title,
  subtitle,
  onClose,
  dirty,
  footer,
  children,
  catalogue,
  simple,
  subscription,
  profile,
  kind,
  alert,
  icon,
  eyebrow,
  conversationId,
}: Omit<PanelProps, "open">) {
  const t = useTranslations("portal.ui");
  const [root] = useState(overlayRoot);
  const [touched, setTouched] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const discardOrigin = useRef<Element | null>(null);
  const confirmation = useRef<HTMLDivElement>(null);
  const slot = usePanelSlot();
  // `#final-panel-title` в документе один: у нижних окон id уникальный (CSS и aria-labelledby ждут канонический у верхнего).
  const titleId = slot.covered ? `final-panel-title-${slot.id}` : "final-panel-title";
  const dialog = useRef<HTMLElement>(null);
  const [markDirty] = useState(() => () => setTouched(true));

  const keepEditing = () => {
    setConfirming(false);
    const previous = discardOrigin.current;
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
  };
  const requestClose = () => {
    if (confirming) return;
    if (dirty ?? touched) {
      discardOrigin.current = document.activeElement;
      setConfirming(true);
    } else onClose();
  };

  const keydown = useEffectEvent((event: KeyboardEvent) => {
    if (!slot.isTop() || document.querySelector(".portal-date-popup")) return;
    if (event.key === "Escape") {
      // Открытая всплывающая панель закрывается первой (её обработчик в `popover.tsx`).
      if (!confirming && document.getElementById("final-popover")?.firstElementChild) return;
      event.preventDefault();
      event.stopPropagation();
      if (confirming) keepEditing();
      else requestClose();
      return;
    }
    if (event.key !== "Tab") return;
    const scope = (confirming ? confirmation.current : dialog.current) ?? root;
    const focusable = [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (element) => element.getClientRects().length && !element.closest("[inert]"),
    );
    const index = focusable.indexOf(document.activeElement as HTMLElement);
    if (event.shiftKey && index <= 0) {
      event.preventDefault();
      focusable.at(-1)?.focus();
    } else if (!event.shiftKey && index === focusable.length - 1) {
      event.preventDefault();
      focusable[0]?.focus();
    }
  });
  useEffect(() => {
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, []);

  const focusInitial = useEffectEvent(() => {
    // За время до кадра дочерняя панель или подтверждение могли уже получить фокус.
    if (!slot.isTop() || confirming) return;
    const element = dialog.current;
    if (element?.isConnected && !element.contains(document.activeElement))
      (element.querySelector<HTMLElement>("[autofocus]") ?? element.querySelector("button"))?.focus({ preventScroll: true });
  });
  useEffect(() => {
    const frame = requestAnimationFrame(() => focusInitial());
    return () => cancelAnimationFrame(frame);
  }, []);

  // «Отмена» среди нескольких кнопок подвала уходит влево (`dialog-cancel`).
  useEffect(() => {
    const buttons = [...(dialog.current?.querySelectorAll<HTMLElement>(":scope > footer button") ?? [])];
    const cancel = buttons.find((button) => ["Отмена", t("cancel")].includes(button.textContent?.trim() ?? ""));
    if (cancel && buttons.length > 1) cancel.classList.add("dialog-cancel");
  });

  // События React всплывают по дереву компонентов: из окна в children этого окна и из всплывающих панелей
  // в #final-popover. Окно отвечает только на события из своего DOM.
  const own = (event: SyntheticEvent) => dialog.current?.contains(event.target as Node) === true;
  const onClick = (event: SyntheticEvent) => {
    const control = own(event) && (event.target as Element).closest<HTMLButtonElement>(CLOSE_ACTIONS);
    if (control && !control.disabled) requestClose();
  };
  const onEdit = (event: SyntheticEvent) => own(event) && (event.target as Element).closest("form") && setTouched(true);

  return createPortal(
    <PanelDirtyContext value={markDirty}>
      <div
        className="final-backdrop"
        data-final-backdrop=""
        inert={confirming || slot.covered}
        onClick={(event) => {
          if (event.target === event.currentTarget) requestClose();
        }}
        onInput={onEdit}
        onChange={onEdit}
      >
        {/* Закрытие по data-fa — делегирование, как в прототипе. */}
        <section
          ref={dialog}
          className={`dialog final-dialog ${catalogue ? "final-dialog-catalogue" : ""} ${simple ? "final-dialog-simple" : ""} ${subscription ? "final-dialog-subscription" : ""} ${profile ? "profile-dialog" : ""} ${conversationId ? "conversation-panel" : ""}`}
          data-panel-kind={kind}
          data-conversation-id={conversationId}
          role={alert ? "alertdialog" : "dialog"}
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={subtitle ? `${titleId}-subtitle` : undefined}
          onClick={onClick}
        >
          <header className="px-6 py-4 border-b border-border flex items-center justify-between gap-4 shrink-0 bg-white">
            <div className="flex items-center gap-3 min-w-0">
              {icon ? (
                <span className="w-9 h-9 bg-primary-soft text-primary rounded-[8px] flex items-center justify-center shrink-0">
                  <Icon name={icon} />
                </span>
              ) : null}
              <div className={conversationId ? "min-w-0 conversation-title" : "min-w-0"}>
                {eyebrow ? <p className="text-xs text-slate-500 mb-1">{eyebrow}</p> : null}
                <h2 id={titleId} className="font-heading text-[20px] font-bold text-slate-900 break-words">
                  {title}
                </h2>
                {subtitle && <p id={`${titleId}-subtitle`} className="mt-1 text-xs text-slate-500">{subtitle}</p>}
              </div>
            </div>
            <GhostButton icon="x" label={t("closeWindow")} data-fa="close-panel" />
          </header>
          <div className="dialog-body final-dialog-body flex-1 overflow-y-auto thin-scroll px-6 py-5 min-h-0">{children}</div>
          <footer className="px-6 py-4 border-t border-border flex flex-wrap items-center justify-end gap-3 shrink-0">
            {footer || <Button label={t("close")} data-fa="close-panel" />}
          </footer>
        </section>
      </div>
      {confirming ? <DiscardConfirmation rootRef={confirmation} onKeep={keepEditing} onDiscard={onClose} /> : null}
    </PanelDirtyContext>,
    root,
  );
}
