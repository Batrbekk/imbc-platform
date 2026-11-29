import { type KeyboardEvent, useRef } from "react";

/**
 * `F.tabs`: переключатель вкладок. Реестровый Tabs на Base UI не взят: его Root/List добавляют
 * обёртки и служебные атрибуты, а `.final-tabs` в стилях прототипа — один контейнер с кнопками-детьми.
 * Стрелки, Home и End переключают вкладку и переносят фокус (roving tabindex).
 */
export function Tabs({
  scope,
  items,
  current,
  counts, className,
  onChange,
}: {
  scope: string;
  items: ReadonlyArray<readonly [value: string, label: string]>;
  current: string;
  counts?: Readonly<Record<string,string>>; className?: string;
  onChange?: (value: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = items.findIndex(([value]) => value === current);
    const last = items.length - 1;
    const next =
      event.key === "ArrowRight" ? (index >= last ? 0 : index + 1)
      : event.key === "ArrowLeft" ? (index <= 0 ? last : index - 1)
      : event.key === "Home" ? 0
      : event.key === "End" ? last
      : -1;
    if (next < 0 || last < 0) return;
    event.preventDefault();
    onChange?.(items[next][0]);
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  }

  return (
    <div className={className?"final-tabs "+className:"final-tabs"} role="tablist" aria-label={scope} ref={list} onKeyDown={onKeyDown}>
      {items.map(([value, label]) => (
        <button
          key={value}
          type="button"
          role="tab"
          aria-selected={value === current}
          tabIndex={value === current ? 0 : -1}
          onClick={() => onChange?.(value)}
        >
          {label}{counts?.[value]!==undefined?<span>{counts[value]}</span>:null}
        </button>
      ))}
    </div>
  );
}
