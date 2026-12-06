import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { Icon } from "./icon";
import { PopoverPanel } from "./popover";
import { RowMenuButton } from "./row-menu-button";

export type RowMenuItem = {
  /** Имя действия — `data-fa` пункта (у недоступного пункта атрибута нет, как в прототипе). */
  id: string;
  label: string;
  icon?: string;
  danger?: boolean;
  /** Пункт недоступен; причина показывается под подписью. */
  disabledReason?: string;
  onSelect: () => void;
};

/**
 * `F.menu` для кнопки строки: кнопка «⋯» и панель `.row-menu` в `#final-popover` (`popAt`, 248px).
 * Фокус — на первом доступном пункте; стрелки, Home и End ходят по доступным пунктам; Tab и Escape закрывают
 * с возвратом фокуса на кнопку; повторный щелчок по кнопке закрывает (`sameRow`). `fa`/`fv` — `data-fa`/`data-fv` кнопки
 * (`F.rowMenuButton(action, id, name)`).
 */
export function RowMenu({ name, items, fa, fv }: { name: string; items: RowMenuItem[]; fa?: string; fv?: string }) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const shown = open && items.length > 0;

  useEffect(() => {
    if (shown) panel.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
  }, [shown]);

  const onKeyDown = (event: KeyboardEvent) => {
    const enabled = [...(panel.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    const index = enabled.indexOf(event.target as HTMLElement);
    const destinations: Record<string, number> = {
      ArrowDown: (index + 1) % enabled.length,
      ArrowUp: (index + enabled.length - 1) % enabled.length,
      Home: 0,
      End: enabled.length - 1,
    };
    if (!Object.hasOwn(destinations, event.key)) return;
    event.preventDefault();
    enabled[destinations[event.key]!]?.focus();
  };

  return (
    <>
      <RowMenuButton name={name} data-fa={fa} data-fv={fv} expanded={shown} ref={setAnchor} onClick={() => setOpen((value) => !value)} />
      {shown ? (
        <PopoverPanel anchor={anchor} onClose={() => setOpen(false)} width={248} closeOnTab panelRef={panel} onKeyDown={onKeyDown}>
          <div role="menu" data-row-actions="" aria-label={anchor?.getAttribute("aria-label") ?? undefined} className="row-menu p-1.5" data-pop-scroll="">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                {...(item.disabledReason ? { disabled: true } : { "data-fa": item.id })}
                className={`w-full text-left px-3 py-2 text-xs rounded-[7px] ${item.danger ? "text-red-700" : "text-slate-700"} hover:bg-slate-50 flex items-center gap-2`}
                onClick={() => {
                  // Фокус — на кнопку до onSelect: панель из пункта запомнит её как «открывший элемент».
                  setOpen(false);
                  anchor?.focus({ preventScroll: true });
                  item.onSelect();
                }}
              >
                {item.icon ? <Icon name={item.icon} /> : null}
                {item.disabledReason ? (
                  <span>
                    {item.label}
                    <small className="block mt-1 text-slate-500">{item.disabledReason}</small>
                  </span>
                ) : (
                  item.label
                )}
              </button>
            ))}
          </div>
        </PopoverPanel>
      ) : null}
    </>
  );
}
