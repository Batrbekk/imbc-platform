// Якорная навигация профиля компании (OP-03): перенос `profileSyncSticky`, `profileAnchorOffset`, `profileMarkActive`,
// `profileMeasureHeader`, `profileScrollSpy`, `scrollProfileTo`, `queueProfileMount` (shared-views.js:4214-4409) (OPR-09).
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

import { SMALL_SCREEN_QUERY } from "@/portal/ui/use-small-screen";

import type { ProfileTab } from "./profile-data";

/** Сколько после щелчка держится цель прокрутки, пока окно до неё не доехало (прототип: 1600 мс). */
const TARGET_MS = 1600;

/**
 * Позиция прокрутки профиля по записи истории: `"<location.key>|<profileId>"` → `scrollY` (R18, OPR-09). Повторное
 * подтверждение сеанса при возврате во вкладку показывает скелет и монтирует рамку заново (страница `company.tsx`),
 * поэтому позиция живёт вне компонента: новая рамка той же записи встаёт туда, где человек читал, а не к разделу
 * из `?tab=` и не наверх. Только в памяти вкладки (не в `sessionStorage`), последние 30 записей.
 */
const POSITIONS_LIMIT = 30;
const positions = new Map<string, number>();
function remember(key: string, top: number) {
  positions.delete(key);
  positions.set(key, top);
  while (positions.size > POSITIONS_LIMIT) positions.delete(positions.keys().next().value as string);
}
/** Только для тестов: модульная память переживает размонтирование, но не должна переходить из теста в тест. */
export function forgetProfilePositions() {
  positions.clear();
}

type Options = {
  tabs: readonly ProfileTab[];
  /**
   * Раздел из `?tab=`: применяется, когда рамка монтируется в записи истории, для которой позиции ещё нет. Смена
   * адреса при смонтированной рамке раздел не меняет.
   */
  initialTab: ProfileTab;
  /** Ключ позиции: `"<location.key>|<profileId>"`. */
  memory: string;
  header: RefObject<HTMLElement | null>;
  bar: RefObject<HTMLElement | null>;
  page: RefObject<HTMLElement | null>;
};

type Spy = {
  active: ProfileTab;
  stickyVisible: boolean;
  scrollTo(tab: ProfileTab, behavior?: ScrollBehavior): void;
};

/** Высота шапки оболочки: `#portal-header`, при его отсутствии — `--topbar-height` корня (`profileShellHeight`). */
function shellHeight() {
  const shell = document.getElementById("portal-header");
  return shell
    ? Math.max(0, shell.getBoundingClientRect().height)
    : parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--topbar-height")) || 0;
}

/**
 * Активный раздел, липкая панель и прокрутка по вкладкам. Адрес не пишется: каждый раздел давал бы переход роутера
 * и терял `location.state.from` ссылки «назад к каталогу». Слушатели и наблюдатели снимаются вместе со страницей.
 */
export function useProfileSpy({ tabs, initialTab, memory, header, bar, page }: Options): Spy {
  const [entry] = useState(initialTab);
  // Позиция этой записи истории, если рамка в ней уже была (повторное монтирование): читается один раз.
  const [restore] = useState(() => positions.get(memory));
  // Запись идёт под ключом текущего адреса: рамка переживает смену адреса при том же профиле.
  const memoryKey = useRef(memory);
  useEffect(() => {
    memoryKey.current = memory;
  }, [memory]);
  const [active, setActive] = useState<ProfileTab>(entry);
  const [stickyVisible, setStickyVisible] = useState(false);
  const controller = useRef<{ scrollTo(tab: ProfileTab, behavior?: ScrollBehavior): void } | null>(null);

  useEffect(() => {
    let current: ProfileTab = entry;
    let visible = false;
    let frame = 0;
    let mountFrame = 0;
    let target: ProfileTab | "" = "";
    let until = 0;
    // Раздел, к которому вела последняя прокрутка: помнится до конца удержания и после того, как он достигнут, —
    // мгновенная прокрутка приходит к цели раньше, чем оболочка успевает схлопнуть шапку. И отступ, с которым
    // страница выровнена по нему.
    let anchor: ProfileTab | "" = "";
    let aligned = 0;
    let motion: ScrollBehavior = "auto";
    // Путь последней прокрутки к разделу (от исходной позиции до цели, с поправками): пока цель не достигнута,
    // окно законно находится где-то на нём.
    let lo = 0;
    let hi = 0;
    // Позиция пишется в память только после входа (восстановления или `?tab=`), иначе первый кадр записал бы
    // позицию до прыжка.
    let ready = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let observer: ResizeObserver | undefined;

    const stickyHeight = () =>
      window.matchMedia?.(SMALL_SCREEN_QUERY).matches ? 0 : bar.current?.getBoundingClientRect().height || 50;
    const anchorOffset = () => shellHeight() + stickyHeight() + 16;
    const section = (tab: ProfileTab) => page.current?.querySelector<HTMLElement>(`#sec-${tab}`) ?? null;

    function clearTarget() {
      clearTimeout(timer);
      timer = undefined;
      target = "";
      anchor = "";
      until = 0;
    }
    // Пока раздел помнится, а высота шапки оболочки или панели изменилась (шапка схлопывается 98 → 44 px после
    // первой прокрутки), прежний отступ выравнивает раздел не там: поправляем тем же способом, каким шла прокрутка
    // к цели (плавная не обрывается скачком, а получает новую конечную точку), и снова удерживаем цель, пока
    // поправка не дойдёт. Высота шапки меняется с переходом (`.shell-topbar { transition: height }`), поэтому
    // поправок столько, сколько кадров идёт переход; их ограничивает время удержания. Поправка идёт в ту же сторону,
    // что и прокрутка, и состояния шапки не меняет. Прототип этого не делает.
    // Страницу, которую сдвинула не шапка (полоса прокрутки, find-in-page — ни колеса, ни касания, ни клавиш), поправка
    // не тянет обратно, а раздел забывается (m4): после достижения цели — если раздел ушёл от выравнивания дальше, чем
    // меняется отступ; пока цель не достигнута — если окно сошло с пути прокрутки к ней.
    function realign() {
      if (!anchor || anchor === tabs[0] || performance.now() >= until) return;
      const goal = section(anchor);
      const offset = anchorOffset();
      if (!goal || offset === aligned) return;
      const top = goal.getBoundingClientRect().top;
      const y = window.scrollY;
      const moved = target ? y < lo - 3 || y > hi + 3 : Math.abs(top - aligned) > Math.abs(offset - aligned) + 3;
      if (moved) {
        clearTarget();
        return;
      }
      aligned = offset;
      target = anchor;
      const next = Math.max(0, top + y - offset);
      lo = Math.min(lo, y, next);
      hi = Math.max(hi, y, next);
      window.scrollTo({ top: next, behavior: motion });
    }
    function markActive(tab: ProfileTab) {
      current = tab;
      setActive(tab);
    }
    function measure() {
      page.current?.style.setProperty("--topbar-height", `${shellHeight()}px`);
      page.current?.style.setProperty("--profile-sticky-bar-height", `${stickyHeight()}px`);
    }
    function syncSticky() {
      if (!header.current || !bar.current) return;
      const rect = header.current.getBoundingClientRect();
      // Шапка без размеров (скрыта или ещё без вёрстки) не «ушла вверх»: панель остаётся скрытой. На телефоне панель
      // скрыта стилем (`display: none`, mobile-cards.css), поэтому «на виду» она не бывает никогда: иначе сообщение о
      // скачивании PDF оказалось бы в панели, которой не видно (NFR-14, OPR-13).
      const phone = Boolean(window.matchMedia?.(SMALL_SCREEN_QUERY).matches);
      const next = !phone && rect.height > 0 && rect.bottom <= shellHeight() + 0.5;
      if (next === visible) return;
      visible = next;
      if (!next && bar.current.contains(document.activeElement))
        page.current
          ?.querySelector<HTMLElement>(`[data-profile-tabs="main"] [data-profile-tab="${current}"]`)
          ?.focus({ preventScroll: true });
      setStickyVisible(next);
    }
    function spy() {
      frame = 0;
      // Высота шапки оболочки меняется при прокрутке (compact) и по ходу перехода: перемеряем на каждом кадре, чтобы
      // `--topbar-height` панели не отставал от неё.
      measure();
      syncSticky();
      const items = Array.from(page.current?.querySelectorAll<HTMLElement>("[data-profile-section]") ?? []);
      if (!items.length) {
        clearTarget();
        return;
      }
      // Разделы на месте — рамка смонтирована: страница, схлопнутая в скелет, сюда не доходит (её слушатели сняты,
      // а `page` пуст), поэтому прижатая к нулю прокрутка сохранённую позицию не затирает.
      if (ready) remember(memoryKey.current, window.scrollY);
      realign();
      const offset = anchorOffset();
      if (target) {
        const goal = items.find((item) => item.dataset.profileSection === target);
        const reached =
          target === tabs[0] ? window.scrollY <= 3 : goal && Math.abs(goal.getBoundingClientRect().top - offset) <= 3;
        if (!reached && performance.now() < until) return;
        // Достигнутая цель отпускает подсветку, но раздел помнится до конца удержания — на случай поправки.
        if (reached) target = "";
        else clearTarget();
      } else if (anchor && anchor !== tabs[0]) {
        // Страница ушла от раздела при той же шапке — её прокрутили сами (полоса прокрутки не даёт ни колеса,
        // ни касания, ни клавиш): поправка больше не нужна.
        const goal = items.find((item) => item.dataset.profileSection === anchor);
        if (!goal || Math.abs(goal.getBoundingClientRect().top - aligned) > 3) anchor = "";
      }
      let found = items[0]!;
      for (const item of items) {
        if (item.getBoundingClientRect().top <= offset + 3) found = item;
        else break;
      }
      // Конец страницы — последний раздел; на странице без прокрутки он не выбирается (иначе короткий профиль
      // всегда подсвечивал бы «Контакты»).
      if (window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4)
        found = items[items.length - 1]!;
      markActive(found.dataset.profileSection as ProfileTab);
    }
    const queueSpy = () => {
      if (!frame) frame = requestAnimationFrame(spy);
    };
    function scrollTo(tab: ProfileTab, behavior: ScrollBehavior = "smooth") {
      const index = tabs.indexOf(tab);
      const goal = section(tab);
      if (index < 0 || !goal) return;
      clearTarget();
      measure();
      markActive(tab);
      target = tab;
      anchor = tab;
      until = performance.now() + TARGET_MS;
      timer = setTimeout(() => {
        clearTarget();
        queueSpy();
      }, TARGET_MS);
      aligned = anchorOffset();
      const top = index === 0 ? 0 : Math.max(0, goal.getBoundingClientRect().top + window.scrollY - aligned);
      lo = Math.min(window.scrollY, top);
      hi = Math.max(window.scrollY, top);
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      motion = reduced ? "auto" : behavior;
      window.scrollTo({ top, behavior: motion });
      queueSpy();
    }
    controller.current = { scrollTo };

    const cancelAnchor = () => {
      clearTarget();
      queueSpy();
    };
    const onResize = () => {
      measure();
      queueSpy();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const element = event.target instanceof Element ? event.target : null;
      if (
        ["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "].includes(event.key) &&
        !(element as HTMLElement | null)?.isContentEditable &&
        !element?.closest("input,textarea,select,[role='textbox']")
      )
        cancelAnchor();
    };
    window.addEventListener("scroll", queueSpy, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("wheel", cancelAnchor, { passive: true });
    window.addEventListener("touchstart", cancelAnchor, { passive: true });
    window.addEventListener("keydown", onKeyDown);

    // `queueProfileMount`: после первой отрисовки меряем, подключаем наблюдателей и прыгаем к разделу из `?tab=` —
    // или, если рамка в этой записи истории уже была, возвращаемся на прежнюю позицию (раздел отметит кадр слежения).
    mountFrame = requestAnimationFrame(() => {
      if (!header.current || !bar.current) return;
      measure();
      if (typeof ResizeObserver === "function") {
        observer = new ResizeObserver(() => {
          measure();
          realign();
          queueSpy();
        });
        for (const element of [header.current, bar.current, document.getElementById("portal-header")])
          if (element) observer.observe(element, { box: "border-box" });
      }
      if (restore !== undefined) {
        clearTarget();
        window.scrollTo({ top: restore, behavior: "auto" });
      } else {
        markActive(entry);
        if (entry === tabs[0]) {
          clearTarget();
          window.scrollTo({ top: 0, behavior: "auto" });
        } else scrollTo(entry, "auto");
      }
      ready = true;
      syncSticky();
      queueSpy();
    });

    return () => {
      controller.current = null;
      cancelAnimationFrame(mountFrame);
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      observer?.disconnect();
      window.removeEventListener("scroll", queueSpy);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("wheel", cancelAnchor);
      window.removeEventListener("touchstart", cancelAnchor);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [entry, restore, tabs, header, bar, page]);

  const scrollTo = useCallback((tab: ProfileTab, behavior?: ScrollBehavior) => controller.current?.scrollTo(tab, behavior), []);
  return { active, stickyVisible, scrollTo };
}
