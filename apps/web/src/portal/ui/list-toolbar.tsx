import { type HTMLAttributes, type ReactNode, useLayoutEffect, useRef } from "react";

import { InlineReset } from "./filter-chips";

/**
 * Общий тулбар реестров (контракт «List toolbar», apps/web/AGENTS.md; замечания владельца 06.12.2026): одна строка —
 * поиск, фильтры по ширине подписи, место под общий «Сбросить», затем справа сортировка и переключатель вида.
 *
 * - Поиск эластичный: занимает свободное место строки до своей ширины по дизайну и первым уступает его остальным.
 * - Переносится только целый контрол. Если строка не помещается, поиск встаёт первой строкой во всю ширину, фильтры,
 *   «Сбросить», сортировка и вид — ниже (`data-stacked`); сортировка не остаётся одна во второй строке.
 * - «Сбросить» один на тулбар, место под него зарезервировано заранее (тулбар не прыгает). Он виден, если задан
 *   фильтр или поиск **или** сортировка отличается от исходной (`sortChanged`), и возвращает в исходное и то, и другое.
 */
export function ListToolbar({
  search,
  children,
  end,
  reset,
  className,
  ...rest
}: {
  /** Поле поиска (`SearchInput` или форма поиска реестра). */
  search?: ReactNode;
  /** Фильтры и кнопки при них («Все фильтры», «Применить») — по ширине содержимого. */
  children?: ReactNode;
  /** Сортировка и переключатель вида — у правого края строки. */
  end?: ReactNode;
  reset?: { scope: string; filtersActive: boolean; sortChanged?: boolean; onReset: () => void };
} & HTMLAttributes<HTMLDivElement>) {
  const root = useRef<HTMLDivElement>(null);
  // Меряет раскладку без `data-stacked`: если какой-то контрол ушёл ниже первой строки, тулбар складывается (поиск —
  // отдельной строкой). Пересчёт — при изменении ширины тулбара и его контролов (смена языка, выбранное значение).
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const measure = () => {
      element.setAttribute("data-stacked", "false");
      const items = [...element.children].filter((child) => child.getClientRects().length);
      const first = items[0]?.getBoundingClientRect();
      const wrapped = !!first && items.some((child) => child.getBoundingClientRect().top >= first.bottom - 1);
      element.setAttribute("data-stacked", String(wrapped));
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const sizes = new ResizeObserver(schedule);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(element);
      for (const child of element.querySelectorAll(":scope > *, :scope > * > *")) sizes.observe(child);
    };
    const children = new MutationObserver(() => {
      watch();
      schedule();
    });
    watch();
    children.observe(element, { childList: true, subtree: true, characterData: true });
    measure();
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      children.disconnect();
    };
  }, []);
  return (
    <div ref={root} {...rest} className={className ? `list-toolbar ${className}` : "list-toolbar"} data-list-toolbar="">
      {search ? <div className="list-toolbar-search">{search}</div> : null}
      {children}
      {reset ? (
        <InlineReset scope={reset.scope} active={reset.filtersActive} sortChanged={reset.sortChanged} onReset={reset.onReset} />
      ) : null}
      {end ? <div className="list-toolbar-end">{end}</div> : null}
    </div>
  );
}
