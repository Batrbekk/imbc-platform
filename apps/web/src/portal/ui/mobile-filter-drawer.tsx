import {
  cloneElement,
  type HTMLAttributes,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";

import { Icon } from "./icon";
import { useSmallScreen } from "./use-small-screen";

export type MobileFilterDrawerProps = {
  /** Часть `id` шторки: `filter-drawer-${scope}`. */
  scope: string;
  /** Open each picker as a detail view of this sheet, with only one visible footer. */
  detailPages?: boolean;
  /** Число в кнопке «Фильтры (n)». */
  count: number;
  /** Поле поиска; на телефоне переезжает в строку над шторкой. */
  search: ReactNode;
  /** Класс строки действий для экрана без поля поиска. */
  rowClassName?: string;
  desktopPanelClass?: string;
  /** На телефоне — в теле шторки после фильтров (`.catalogue-list-controls`), на компьютере — после панели. */
  extras?: ReactNode;
  panelProps?: HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string>;
  /** Снять снимок состояния фильтров. */
  onOpen: () => void;
  /** Закрыть, оставить изменения. */
  onApply: () => void;
  /** Закрыть и вернуть снимок (крестик, фон, Escape, переход на ширину компьютера). */
  onCancel: () => void;
  /** «Сбросить» в подвале: шторка остаётся открытой. */
  onReset: () => void;
  /** Содержимое `.filter-panel`; на телефоне поле поиска вынесено в строку, и аргумент — `null`. */
  children: (search: ReactNode | null) => ReactNode;
};

const FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

/**
 * `mountDrawer`, `openDrawer`, `closeDrawer` и клавиатура из js/mobile.js (NFR-14). На компьютере — обычная
 * `.filter-panel`; на телефоне (≤768 px) — строка с поиском и кнопкой «Фильтры (n)», а панель становится нижней
 * шторкой. Состояние фильтров не хранится: снимок и откат — у вызывающего (`onOpen`/`onCancel`).
 * Готовая шторка/Sheet из реестра shadcn не подходит: её Portal выносит панель из `#main-content`,
 * а CSS прототипа ждёт `#main-content .mobile-filter-drawer`.
 */
export function MobileFilterDrawer({
  scope,
  detailPages = false,
  count,
  search,
  rowClassName,
  desktopPanelClass = "filter-panel",
  extras,
  panelProps,
  onOpen,
  onApply,
  onCancel,
  onReset,
  children,
}: MobileFilterDrawerProps) {
  const t = useTranslations("portal.ui");
  const format = useFormat();
  const small = useSmallScreen();
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const shown = small && open;
  const id = `filter-drawer-${scope}`;

  const cancel = () => {
    setOpen(false);
    onCancel();
    trigger.current?.focus({ preventScroll: true });
  };
  const cancelFromKeyboard = useEffectEvent(cancel);
  const cancelByResize = useEffectEvent(onCancel);

  // Переход на ширину компьютера при открытой шторке — отмена без возврата фокуса (`sync` в js/mobile.js).
  if (open && !small) setOpen(false);
  const wasShown = useRef(false);
  useEffect(() => {
    if (wasShown.current && !shown && !small) cancelByResize();
    wasShown.current = shown;
  }, [shown, small]);

  useEffect(() => {
    if (!shown) return;
    document.body.classList.add("mobile-filter-open");
    close.current?.focus({ preventScroll: true });
    return () => document.body.classList.remove("mobile-filter-open");
  }, [shown]);

  useEffect(() => {
    if (!shown) return;
    const keydown = (event: KeyboardEvent) => {
      if (document.querySelector("#final-overlay .final-dialog, .portal-date-popup")) return;
      const options = panel.current?.querySelector<HTMLElement>(":scope > .mobile-filter-detail")
        ?? document.querySelector<HTMLElement>("#final-popover [data-final-pop]");
      if (event.key === "Escape" && !options) {
        event.preventDefault();
        event.stopImmediatePropagation();
        cancelFromKeyboard();
      }
      if (event.key !== "Tab") return;
      const group = options && !panel.current?.contains(options) ? options : panel.current;
      const targets = [...(group?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter(
        (node) => node.getClientRects().length && getComputedStyle(node).visibility === "visible" && node.tabIndex >= 0,
      );
      if (!targets.length) return;
      const active = document.activeElement as HTMLElement | null;
      const first = targets[0]!;
      const last = targets[targets.length - 1]!;
      if (!active || !targets.includes(active) || (event.shiftKey ? active === first : active === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({ preventScroll: true });
      }
    };
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  }, [shown]);

  if (!small) {
    return (
      <>
        <div {...panelProps} className={[desktopPanelClass, panelProps?.className].filter(Boolean).join(" ")}>
          {children(search)}
        </div>
        {extras}
      </>
    );
  }

  const searchInRow = isValidElement<{ className?: string }>(search) ? (
    cloneElement(search as ReactElement<{ className?: string }>, {
      className: [search.props.className, "mobile-filter-search"].filter(Boolean).join(" "),
    })
  ) : search ? (
    <div className="mobile-filter-search relative">{search}</div>
  ) : null;

  return (
    <>
      <div className={rowClassName ? `mobile-filter-row ${rowClassName}` : "mobile-filter-row"}>
        {searchInRow}
        <button
          ref={trigger}
          type="button"
          className="button button--secondary mobile-filter-trigger"
          aria-haspopup="dialog"
          aria-controls={id}
          aria-expanded={shown}
          aria-label={count > 0 ? t("filtersCount", { count: format.number(count) }) : undefined}
          onClick={() => {
            if (open) return;
            onOpen();
            setOpen(true);
          }}
        >
          <Icon name="funnel" />
          <span className="mobile-filter-label">{t("filters")}</span>
          <span className="mobile-filter-count" aria-hidden="true" hidden={count <= 0}>
            {format.number(count)}
          </span>
        </button>
      </div>
      <div
        {...panelProps}
        ref={panel}
        id={id}
        data-filter-detail-pages={shown && detailPages ? "" : undefined}
        className={["filter-panel", panelProps?.className, "mobile-filter-panel", shown ? "mobile-filter-drawer" : ""]
          .filter(Boolean)
          .join(" ")}
        {...(shown
          ? { "data-open": "true", role: "dialog", "aria-labelledby": `${id}-title`, "aria-modal": true as const }
          : {})}
      >
        <header className="mobile-filter-header mobile-filter-chrome">
          <h2 id={`${id}-title`}>{t("filters")}</h2>
          <button ref={close} type="button" className="button button--ghost" aria-label={t("close")} onClick={() => cancel()}>
            <Icon name="x" />
          </button>
        </header>
        <div className="mobile-filter-body">
          {(!detailPages || shown) && children(null)}
          {extras}
        </div>
        <footer className="mobile-filter-footer mobile-filter-chrome">
          <button type="button" className="button button--secondary mobile-filter-reset" onClick={onReset}>
            {t("reset")}
          </button>
          <button
            type="button"
            className="button button--primary mobile-filter-apply"
            onClick={() => {
              setOpen(false);
              onApply();
              trigger.current?.focus({ preventScroll: true });
            }}
          >
            {t("apply")}
          </button>
        </footer>
      </div>
      {shown
        ? createPortal(
            <div className="mobile-filter-backdrop" aria-hidden="true" data-open="true" onClick={() => cancel()} />,
            document.body,
          )
        : null}
    </>
  );
}
