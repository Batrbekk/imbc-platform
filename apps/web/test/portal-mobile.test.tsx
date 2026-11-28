import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Badge } from "@/portal/ui/badge";
import { FilterChoice } from "@/portal/ui/filter-choice";
import { MobileCardEmpty, MobileCardList, MobileCardSkeleton, MobileRowCard } from "@/portal/ui/mobile-cards";
import { MobileFilterDrawer } from "@/portal/ui/mobile-filter-drawer";
import { SearchInput } from "@/portal/ui/search-input";
import { SMALL_SCREEN_QUERY, useSmallScreen } from "@/portal/ui/use-small-screen";

import ru from "../messages/ru.json";
import { mockSmallScreen } from "./support/media";

afterEach(() => {
  cleanup();
  document.getElementById("final-popover")?.remove();
  document.body.className = "";
});

const intl = (node: React.ReactNode) => (
  <IntlProvider locale="ru" messages={ru}>
    {node}
  </IntlProvider>
);

function inRouter(node: React.ReactNode) {
  const router = createMemoryRouter([{ path: "*", element: node }], { initialEntries: ["/"] });
  return intl(<RouterProvider router={router} />);
}

describe("useSmallScreen (smallScreen из js/mobile.js)", () => {
  it("следует matchMedia, включая 768 px", () => {
    expect(SMALL_SCREEN_QUERY).toBe("(max-width: 768px)");
    const media = mockSmallScreen(true);
    const { result } = renderHook(() => useSmallScreen());
    expect(result.current).toBe(true);
    media.set(false);
    expect(result.current).toBe(false);
    media.set(true);
    expect(result.current).toBe(true);
  });
});

describe("MobileRowCard (renderCard из js/mobile-cards.js, NFR-14)", () => {
  it("повторяет разметку renderCard", () => {
    const { container } = render(
      inRouter(
        <MobileCardList>
          <MobileRowCard
            title="ТОО Ромашка"
            identifier="123456789012"
            avatar={<span className="avatar-stub">Р</span>}
            open={{ to: "/companies/7", state: { from: "x" }, fa: "company-open", fv: "7|about" }}
            badges={[<Badge key="1" label="Проверен" />, <Badge key="2" label="Tier 1" />, <Badge key="3" label="Лишняя" />]}
            menu={<button type="button" data-row-menu="">меню</button>}
            fields={[
              { label: "Регион", value: "Астана" },
              { label: "Пусто", value: "" },
              { label: "Нет", value: null },
              { label: "Продукция", value: <span>Клапаны</span> },
            ]}
          />
        </MobileCardList>,
      ),
    );
    const list = container.querySelector("ul.mobile-card-list")!;
    expect(list.getAttribute("role")).toBe("list");
    const card = list.querySelector(":scope > li.mobile-row-card.card")!;
    expect([...card.children].map((n) => n.tagName)).toEqual(["HEADER", "DL"]);
    const header = card.querySelector(":scope > header.mobile-card-header")!;
    expect([...header.children].map((n) => n.className)).toEqual(["mobile-card-heading", "mobile-card-statuses"]);
    const heading = header.querySelector(":scope > h3.mobile-card-heading")!;
    const open = heading.querySelector(":scope > a.mobile-card-open")!;
    expect(open.getAttribute("href")).toBe("/companies/7");
    expect(open.getAttribute("data-fa")).toBe("company-open");
    expect(open.getAttribute("data-fv")).toBe("7|about");
    expect([...open.children].map((n) => n.className)).toEqual(["avatar-stub", "mobile-card-title", "ph ph-caret-right"]);
    const title = open.querySelector(":scope > span.mobile-card-title")!;
    expect([...title.children].map((n) => [n.tagName, n.className, n.textContent])).toEqual([
      ["SPAN", "mobile-card-identifier", "123456789012"],
      ["SPAN", "", "ТОО Ромашка"],
    ]);
    const statuses = header.querySelector(":scope > div.mobile-card-statuses")!;
    expect(statuses.querySelectorAll(".badge")).toHaveLength(2);
    expect(statuses.textContent).not.toContain("Лишняя");
    expect(statuses.lastElementChild?.getAttribute("data-row-menu")).toBe("");
    const fields = card.querySelectorAll(":scope > dl.mobile-card-fields > div.mobile-card-field");
    expect([...fields].map((f) => f.querySelector("dt.mobile-card-label")?.textContent)).toEqual(["Регион", "Продукция"]);
    const value = fields[1]!.querySelector(":scope > dd.mobile-card-value > div.mobile-card-value-content")!;
    expect(value.textContent).toBe("Клапаны");
  });

  it("кнопка открытия, без неё — span.mobile-card-identity без значка; без плашек и полей блоков нет", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <MobileRowCard title="Заявка" open={{ onClick, fa: "request-open", fv: "5" }} fields={[]} />,
    );
    const button = container.querySelector("h3 > button.mobile-card-open")!;
    expect(button.getAttribute("type")).toBe("button");
    expect(button.getAttribute("data-fa")).toBe("request-open");
    expect(button.getAttribute("data-fv")).toBe("5");
    expect(button.querySelector(".ph-caret-right")).not.toBeNull();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".mobile-card-statuses")).toBeNull();
    expect(container.querySelector("dl")).toBeNull();
    rerender(<MobileRowCard title="" fields={[]} />);
    const identity = container.querySelector("h3 > span.mobile-card-identity")!;
    expect(identity.querySelector(".ph")).toBeNull();
    expect(identity.textContent).toBe("—");
    expect(container.querySelector(".mobile-card-open")).toBeNull();
  });

  it("только меню строки — тоже в .mobile-card-statuses", () => {
    const { container } = render(<MobileRowCard title="A" menu={<button type="button">m</button>} fields={[]} />);
    expect(container.querySelector("header > .mobile-card-statuses > button")).not.toBeNull();
  });
});

describe("MobileCardSkeleton и MobileCardEmpty (skeletonCard, emptyCard)", () => {
  it("три карточки с тремя линиями, role=status", () => {
    const { container } = render(intl(<MobileCardSkeleton />));
    const status = screen.getByRole("status", { name: "Загрузка…" });
    const cards = status.querySelectorAll("ul.mobile-card-list > li.mobile-row-card.card");
    expect(cards).toHaveLength(3);
    for (const card of cards) {
      expect(card.getAttribute("aria-hidden")).toBe("true");
      expect(card.querySelectorAll(":scope > span.skeleton.skeleton-line")).toHaveLength(3);
    }
    expect(container.querySelectorAll("li")).toHaveLength(3);
  });
  it("число карточек задаётся", () => {
    const { container } = render(intl(<MobileCardSkeleton cards={5} />));
    expect(container.querySelectorAll("li")).toHaveLength(5);
  });
  it("пустая карточка — li.mobile-row-card.card с содержимым", () => {
    const { container } = render(
      <MobileCardList>
        <MobileCardEmpty>
          <p>Ничего не найдено</p>
        </MobileCardEmpty>
      </MobileCardList>,
    );
    const card = container.querySelector("ul > li.mobile-row-card.card")!;
    expect(card.textContent).toBe("Ничего не найдено");
  });
});

describe("MobileFilterDrawer (mountDrawer, openDrawer, closeDrawer из js/mobile.js)", () => {
  function setup(extra: { count?: number; inside?: React.ReactNode } = {}) {
    const handlers = { onOpen: vi.fn(), onApply: vi.fn(), onCancel: vi.fn(), onReset: vi.fn() };
    const view = render(
      intl(
        <main id="main-content">
          <MobileFilterDrawer
            scope="catalogue"
            count={extra.count ?? 2}
            search={<SearchInput value="" onChange={() => {}} placeholder="Поиск" />}
            extras={<div className="catalogue-list-controls">сортировка</div>}
            panelProps={{ "data-filter-scope": "catalogue" }}
            {...handlers}
          >
            {(search) => (
              <>
                {search}
                <span className="inside">фильтры</span>
                {extra.inside}
              </>
            )}
          </MobileFilterDrawer>
        </main>,
      ),
    );
    return { ...view, ...handlers };
  }

  it("Фильтры (n), открытие, фокус, Escape и фон отменяют", async () => {
    mockSmallScreen(true);
    const user = userEvent.setup();
    const { onOpen, onApply, onCancel, onReset, container } = setup();
    const row = container.querySelector("div.mobile-filter-row")!;
    expect(row.querySelector(":scope > .mobile-filter-search input")).not.toBeNull();
    const trigger = screen.getByRole("button", { name: "Фильтры (2)" });
    expect(trigger.className).toBe("button button--secondary mobile-filter-trigger");
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-controls")).toBe("filter-drawer-catalogue");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.querySelector(":scope > i.ph-funnel")).not.toBeNull();
    expect(trigger.querySelector(".mobile-filter-label")?.textContent).toBe("Фильтры");
    const count = trigger.querySelector(".mobile-filter-count")!;
    expect(count.textContent).toBe("2");
    expect(count.getAttribute("aria-hidden")).toBe("true");
    expect(count.hasAttribute("hidden")).toBe(false);

    const panel = container.querySelector("div.filter-panel.mobile-filter-panel")!;
    expect(panel.id).toBe("filter-drawer-catalogue");
    expect(panel.getAttribute("data-filter-scope")).toBe("catalogue");
    expect(panel.hasAttribute("role")).toBe(false);
    expect(panel.classList).not.toContain("mobile-filter-drawer");
    expect(panel.querySelector(":scope > .mobile-filter-body > .inside")).not.toBeNull();
    expect(panel.querySelector(":scope > .mobile-filter-body > .catalogue-list-controls")).not.toBeNull();
    expect(panel.querySelector(".mobile-filter-body input[type=search]")).toBeNull();

    await user.click(trigger);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(panel.getAttribute("aria-modal")).toBe("true");
    expect(panel.getAttribute("data-open")).toBe("true");
    expect(panel.classList).toContain("mobile-filter-drawer");
    expect(panel.getAttribute("aria-labelledby")).toBe("filter-drawer-catalogue-title");
    expect(panel.querySelector("h2#filter-drawer-catalogue-title")?.textContent).toBe("Фильтры");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.body.classList).toContain("mobile-filter-open");
    const close = screen.getByRole("button", { name: "Закрыть" });
    expect(close.className).toBe("button button--ghost");
    expect(document.activeElement).toBe(close);
    const backdrop = document.body.querySelector(":scope > .mobile-filter-backdrop")!;
    expect(backdrop.getAttribute("aria-hidden")).toBe("true");
    expect(backdrop.getAttribute("data-open")).toBe("true");

    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(panel.hasAttribute("role")).toBe(false);
    expect(document.body.classList).not.toContain("mobile-filter-open");
    expect(document.body.querySelector(".mobile-filter-backdrop")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);

    await user.click(trigger);
    fireEvent.click(document.body.querySelector(".mobile-filter-backdrop")!);
    expect(onCancel).toHaveBeenCalledTimes(2);

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Закрыть" }));
    expect(onCancel).toHaveBeenCalledTimes(3);

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Сбросить" }));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(panel.getAttribute("data-open")).toBe("true");
    const footer = panel.querySelector(":scope > footer.mobile-filter-footer.mobile-filter-chrome")!;
    expect(footer.querySelector("button.button.button--secondary.mobile-filter-reset")).not.toBeNull();
    await user.click(footer.querySelector("button.button.button--primary.mobile-filter-apply")!);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(3);
    expect(panel.hasAttribute("data-open")).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(panel.querySelector(":scope > header.mobile-filter-header.mobile-filter-chrome")).not.toBeNull();
  });

  it("без выбранных фильтров: без aria-label, счётчик скрыт", () => {
    mockSmallScreen(true);
    setup({ count: 0 });
    const trigger = document.querySelector(".mobile-filter-trigger")!;
    expect(trigger.hasAttribute("aria-label")).toBe(false);
    expect(trigger.querySelector(".mobile-filter-count")?.hasAttribute("hidden")).toBe(true);
  });

  it("Escape при открытой панели выбора закрывает только панель", async () => {
    mockSmallScreen(true);
    const user = userEvent.setup();
    const { onCancel } = setup({
      inside: (
        <FilterChoice id="sort" value="" label="Регион" options={[{ value: "a", label: "Альфа" }]} onChange={() => {}} />
      ),
    });
    await user.click(screen.getByRole("button", { name: "Фильтры (2)" }));
    await user.click(document.getElementById("sort")!);
    expect(document.querySelector("#final-popover [data-final-pop]")).not.toBeNull();
    await user.keyboard("{Escape}");
    expect(document.querySelector("#final-popover [data-final-pop]")).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("Tab циклится внутри шторки", async () => {
    mockSmallScreen(true);
    // jsdom не считает раскладку: делаем видимыми все узлы, как их видит браузер.
    const rects = vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    try {
      const user = userEvent.setup();
      setup();
      await user.click(screen.getByRole("button", { name: "Фильтры (2)" }));
      const close = screen.getByRole("button", { name: "Закрыть" });
      const apply = document.querySelector<HTMLElement>(".mobile-filter-apply")!;
      apply.focus();
      await user.tab();
      expect(document.activeElement).toBe(close);
      await user.tab({ shift: true });
      expect(document.activeElement).toBe(apply);
    } finally {
      rects.mockRestore();
    }
  });

  it("переход на компьютерную ширину при открытой шторке — onCancel", async () => {
    const media = mockSmallScreen(true);
    const user = userEvent.setup();
    const { onCancel } = setup();
    await user.click(screen.getByRole("button", { name: "Фильтры (2)" }));
    media.set(false);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(document.body.classList).not.toContain("mobile-filter-open");
    expect(document.querySelector(".mobile-filter-backdrop")).toBeNull();
    expect(document.querySelector(".mobile-filter-row")).toBeNull();
  });

  it("шторка на компьютере — обычная .filter-panel с поиском внутри", () => {
    mockSmallScreen(false);
    const { container } = setup();
    const panel = container.querySelector("div.filter-panel")!;
    expect(panel.classList).not.toContain("mobile-filter-panel");
    expect(panel.id).toBe("");
    expect(panel.getAttribute("data-filter-scope")).toBe("catalogue");
    expect(panel.querySelector("input[type=search]")).not.toBeNull();
    expect(panel.querySelector(".inside")).not.toBeNull();
    expect(panel.nextElementSibling?.className).toBe("catalogue-list-controls");
    expect(container.querySelector(".mobile-filter-row, .mobile-filter-trigger, .mobile-filter-header")).toBeNull();
  });
});
