import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { defaults, type FilterModel } from "@/features/portal-inquiries/client";
import { InquiryFilters } from "@/features/portal-inquiries/filters";
import { ListToolbar } from "@/portal/ui/list-toolbar";

import ru from "../messages/ru.json";
import { mockSmallScreen } from "./support/media";

const intl = (node: React.ReactNode) => (
  <IntlProvider locale="ru" messages={ru} timeZone="Asia/Almaty">
    {node}
  </IntlProvider>
);
afterEach(cleanup);

describe("ListToolbar — общий тулбар реестров (замечания владельца 06.12.2026)", () => {
  it("порядок: поиск, фильтры, зарезервированный «Сбросить», затем сортировка и вид справа", () => {
    const onReset = vi.fn();
    const { rerender } = render(
      intl(
        <ListToolbar
          search={<input type="search" aria-label="Поиск" />}
          reset={{ scope: "t", filtersActive: false, sortChanged: false, onReset }}
          end={<button type="button">Сортировка</button>}
        >
          <button type="button">Регион</button>
        </ListToolbar>,
      ),
    );
    const bar = document.querySelector<HTMLElement>("[data-list-toolbar]")!;
    expect([...bar.children].map((child) => child.className)).toEqual([
      "list-toolbar-search",
      "",
      "filter-reset-slot",
      "list-toolbar-end",
    ]);
    // Место под «Сбросить» есть заранее; невидимая кнопка выключена и скрыта от вспомогательных технологий.
    const slot = bar.querySelector(".filter-reset-slot")!;
    expect(slot.getAttribute("data-reset-visible")).toBe("false");
    const hidden = slot.querySelector("button")!;
    expect(hidden.disabled).toBe(true);
    expect(hidden.getAttribute("aria-hidden")).toBe("true");
    // Сортировка не по умолчанию — тот же общий «Сбросить».
    rerender(
      intl(
        <ListToolbar
          search={<input type="search" aria-label="Поиск" />}
          reset={{ scope: "t", filtersActive: false, sortChanged: true, onReset }}
          end={<button type="button">Сортировка</button>}
        >
          <button type="button">Регион</button>
        </ListToolbar>,
      ),
    );
    expect(slot.getAttribute("data-reset-visible")).toBe("true");
    fireEvent.click(within(bar).getByRole("button", { name: ru.portal.ui.reset }));
    expect(onReset).toHaveBeenCalledOnce();
  });
});

describe("Запросы: сортировка не по умолчанию показывает «Сбросить» (SYS-05)", () => {
  it("«Сортировка: Автор» без фильтров — «Сбросить» виден и возвращает «Создано, сначала новые»", () => {
    mockSmallScreen(false);
    const onChange = vi.fn<(next: FilterModel) => void>();
    const value: FilterModel = { ...defaults, sort: "author", order: "asc" };
    render(intl(<InquiryFilters value={value} onChange={onChange} authors={[]} isOperator />));
    const slot = document.querySelector(".requests-filter-panel [data-list-toolbar] .filter-reset-slot")!;
    expect(slot.getAttribute("data-reset-visible")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: ru.portal.ui.reset }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ sort: defaults.sort, order: defaults.order, offset: 0 }));
  });

  it("исходная сортировка без условий — «Сбросить» скрыт, место занято", () => {
    mockSmallScreen(false);
    render(intl(<InquiryFilters value={defaults} onChange={vi.fn()} authors={[]} isOperator />));
    expect(document.querySelector(".requests-filter-panel [data-list-toolbar] .filter-reset-slot")?.getAttribute("data-reset-visible")).toBe("false");
  });
});
