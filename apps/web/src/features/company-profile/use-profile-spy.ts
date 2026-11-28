// Якорная навигация профиля компании (OP-03): перенос `profileSyncSticky`, `profileAnchorOffset`, `profileMarkActive`,
// `profileMeasureHeader`, `profileScrollSpy`, `scrollProfileTo`, `queueProfileMount` (shared-views.js:4214-4409) (OPR-09).
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

import { SMALL_SCREEN_QUERY } from "@/portal/ui/use-small-screen";

import type { ProfileTab } from "./profile-data";

/** Сколько после щелчка держится цель прокрутки, пока окно до неё не доехало (прототип: 1600 мс). */
const TARGET_MS = 1600;

type Options = {
  tabs: readonly ProfileTab[];
  /** Читается один раз, при входе на страницу: смена адреса позже раздел не меняет. */
  initialTab: ProfileTab;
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
export function useProfileSpy({ tabs, initialTab, header, bar, page }: Options): Spy {
  const [entry] = useState(initialTab);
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
    // Отступ, с которым страница выровнена по цели, и число поправок: оболочка меняет высоту шапки при прокрутке.
    let aligned = 0;
    let corrections = 0;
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
      until = 0;
      corrections = 0;
    }
    // Пока цель удерживается, а высота шапки оболочки или панели изменилась (шапка схлопывается 98 → 44 px после
    // первой прокрутки), прежний отступ выравнивает раздел не там: поправляем мгновенно. Прототип этого не делает.
    function realign() {
      if (!target || target === tabs[0] || performance.now() >= until || corrections >= 3) return;
      const goal = section(target);
      const offset = anchorOffset();
      if (!goal || offset === aligned) return;
      aligned = offset;
      corrections += 1;
      window.scrollTo({ top: Math.max(0, goal.getBoundingClientRect().top + window.scrollY - offset), behavior: "auto" });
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
      // Шапка без размеров (скрыта или ещё без вёрстки) не «ушла вверх»: панель остаётся скрытой.
      const next = rect.height > 0 && rect.bottom <= shellHeight() + 0.5;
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
      realign();
      const offset = anchorOffset();
      if (target) {
        const goal = items.find((item) => item.dataset.profileSection === target);
        const reached =
          target === tabs[0] ? window.scrollY <= 3 : goal && Math.abs(goal.getBoundingClientRect().top - offset) <= 3;
        if (!reached && performance.now() < until) return;
        clearTarget();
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
      until = performance.now() + TARGET_MS;
      timer = setTimeout(() => {
        clearTarget();
        queueSpy();
      }, TARGET_MS);
      aligned = anchorOffset();
      const top = index === 0 ? 0 : Math.max(0, goal.getBoundingClientRect().top + window.scrollY - aligned);
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top, behavior: reduced ? "auto" : behavior });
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

    // `queueProfileMount`: после первой отрисовки меряем, подключаем наблюдателей и прыгаем к разделу из `?tab=`.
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
      markActive(entry);
      if (entry === tabs[0]) {
        clearTarget();
        window.scrollTo({ top: 0, behavior: "auto" });
      } else scrollTo(entry, "auto");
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
  }, [entry, tabs, header, bar, page]);

  const scrollTo = useCallback((tab: ProfileTab, behavior?: ScrollBehavior) => controller.current?.scrollTo(tab, behavior), []);
  return { active, stickyVisible, scrollTo };
}
