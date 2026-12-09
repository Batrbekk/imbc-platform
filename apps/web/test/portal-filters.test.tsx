import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Choice } from "@/portal/ui/choice";
import { Filter } from "@/portal/ui/filter";
import { FilterChips, InlineReset } from "@/portal/ui/filter-chips";
import { FilterChoice } from "@/portal/ui/filter-choice";
import { type FilterState, type FilterValue, hasFilters, periodActive, sortedOptions } from "@/portal/ui/filter-state";
import { Panel } from "@/portal/ui/panel";
import { PeriodFilter } from "@/portal/ui/period-filter";

import ru from "../messages/ru.json";

afterEach(() => {
  cleanup();
  document.getElementById("final-popover")?.remove();
});

function intl(node: React.ReactNode) {
  return (
    <IntlProvider locale="ru" messages={ru}>
      {node}
    </IntlProvider>
  );
}

const REGIONS = [
  { value: "b", label: "Бета" },
  { value: "a", label: "Альфа" },
  { value: "c", label: "Гамма" },
];

describe("sortedOptions (F.sortedOptions)", () => {
  it("сортирует по подписи с учётом чисел и без учёта регистра", () => {
    const items = [{ label: "Тип 10" }, { label: "тип 2" }, { label: "Альфа" }];
    expect(sortedOptions(items, "ru").map((o) => o.label)).toEqual(["Альфа", "тип 2", "Тип 10"]);
  });
  it("фильтрует по подстроке без учёта регистра и по пробелам вокруг запроса", () => {
    expect(sortedOptions(REGIONS, "ru", "  ГАМ ").map((o) => o.value)).toEqual(["c"]);
    expect(sortedOptions(REGIONS, "ru", "").map((o) => o.value)).toEqual(["a", "b", "c"]);
  });
});

describe("hasFilters / periodActive", () => {
  it("пустое состояние — нет фильтров", () => {
    expect(hasFilters({ filters: { region: [] }, q: "  " })).toBe(false);
    expect(hasFilters(undefined)).toBe(false);
  });
  it("поиск, значения, расширенные поля, код и период считаются фильтрами", () => {
    expect(hasFilters({ q: "x" })).toBe(true);
    expect(hasFilters({ filters: { region: ["a"] } })).toBe(true);
    expect(hasFilters({ advanced: { a: "any", b: "" } })).toBe(false);
    expect(hasFilters({ advanced: { a: "yes" } })).toBe(true);
    expect(hasFilters({ code: "1" })).toBe(true);
    expect(hasFilters({ from: "2026-01-01" })).toBe(true);
  });
  it("период по умолчанию: активен только при отличии от него", () => {
    const defaultPeriod = { from: "2026-01-01", to: "2026-12-31" };
    expect(periodActive({ defaultPeriod, from: "2026-01-01", to: "2026-12-31" })).toBe(false);
    expect(periodActive({ defaultPeriod, from: "2026-02-01", to: "2026-12-31" })).toBe(true);
    expect(hasFilters({ defaultPeriod, from: "2026-01-01", to: "2026-12-31" })).toBe(false);
  });
});

function Harness({ onState }: { onState?: (s: FilterState) => void }) {
  const [state, setState] = useState<FilterState>({ filters: { region: [] }, q: "" });
  const set = (next: FilterState) => {
    setState(next);
    onState?.(next);
  };
  const region = state.filters?.region ?? [];
  return (
    <div>
      <Filter
        id="s|region"
        label="Регион"
        options={REGIONS}
        value={region}
        onChange={(values) => set({ ...state, filters: { ...state.filters, region: values } })}
      />
      <FilterChips
        scope="s"
        state={state}
        facets={{ region: REGIONS }}
        onRemove={(key, value) =>
          set({
            ...state,
            filters: { ...state.filters, [key]: (state.filters?.[key] ?? []).filter((v) => v !== value) },
          })
        }
        onClearPeriod={() => set({ ...state, from: "", to: "" })}
        onReset={() => set({ filters: { region: [] }, q: "", from: "", to: "" })}
      />
    </div>
  );
}

describe("Filter (F.filter, drawFacet) и FilterChips (F.chips)", () => {
  it("разметка закрытого фильтра как у F.filterControl", () => {
    render(intl(<Harness />));
    const control = document.querySelector(".filter-control") as HTMLElement;
    expect(control.getAttribute("data-filter-active")).toBe("false");
    const trigger = control.querySelector("button.filter-btn.filter-selection-trigger") as HTMLElement;
    expect(trigger.getAttribute("type")).toBe("button");
    expect(trigger.getAttribute("data-fa")).toBe("filter");
    expect(trigger.getAttribute("data-fv")).toBe("s|region");
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-label")).toBe("Регион");
    expect(trigger.querySelector("span.filter-selection-label[data-choice-label]")?.textContent).toBe("Регион");
    expect(trigger.querySelector("svg.filter-chevron")).not.toBeNull();
    expect(control.querySelector(".filter-clear")).toBeNull();
    expect(document.querySelector(".selected-chip")).toBeNull();
  });

  it("выбор значения: сводка на кнопке, чип, кнопка очистки", async () => {
    const user = userEvent.setup();
    render(intl(<Harness />));
    await user.click(screen.getByRole("button", { name: "Регион" }));
    const pop = document.querySelector("#final-popover > [data-final-pop]") as HTMLElement;
    expect(pop.className).toContain("faceted-popover");
    expect(pop.querySelector(".faceted-popover-summary.filter-popover-summary p")?.textContent).toBe("Все значения");
    await user.click(within(pop).getByRole("checkbox", { name: "Бета" }));
    expect(pop.querySelector(".filter-popover-summary p")?.textContent).toBe("Выбрано: Бета");
    const control = document.querySelector(".filter-control") as HTMLElement;
    expect(control.getAttribute("data-filter-active")).toBe("true");
    expect(control.querySelector(".filter-selection-label")?.textContent).toBe("Бета");
    expect(control.querySelector("button.filter-selection-trigger")?.getAttribute("aria-label")).toBe("Регион: Бета");
    // C-32 (пакет №2): в тулбаре списка у кнопки нет своего крестика — значение снимает его чип или «Сбросить».
    expect(control.querySelector(".filter-clear")).toBeNull();
    expect(document.querySelector("button.selected-chip")?.textContent).toBe("Бета");
    await user.click(within(pop).getByRole("checkbox", { name: "Гамма" }));
    expect(control.querySelector(".filter-selection-label")?.textContent).toBe("Регион");
    expect(control.querySelector(".filter-count-badge")?.textContent).toBe("2");
  });

  it("удаление чипа снимает значение, «Сбросить» очищает всё", async () => {
    const user = userEvent.setup();
    render(intl(<Harness />));
    await user.click(screen.getByRole("button", { name: "Регион" }));
    const pop = document.querySelector("[data-final-pop]") as HTMLElement;
    await user.click(within(pop).getByRole("checkbox", { name: "Бета" }));
    await user.click(within(pop).getByRole("checkbox", { name: "Альфа" }));
    await user.keyboard("{Escape}");
    expect(document.querySelector("[data-final-pop]")).toBeNull();
    const chips = () => Array.from(document.querySelectorAll("button.selected-chip")).map((c) => c.textContent);
    expect(chips()).toHaveLength(2);
    await user.click(screen.getByText("Бета", { selector: "button.selected-chip" }));
    expect(chips()).toEqual(["Альфа"]);
    await user.click(document.querySelector("button.filter-reset") as HTMLElement);
    expect(chips()).toEqual([]);
    expect(document.querySelector(".filter-control")?.getAttribute("data-filter-active")).toBe("false");
  });

  it("поиск внутри списка без учёта регистра; «Ничего не найдено»", async () => {
    const user = userEvent.setup();
    render(intl(<Harness />));
    await user.click(screen.getByRole("button", { name: "Регион" }));
    const pop = document.querySelector("[data-final-pop]") as HTMLElement;
    const search = within(pop).getByRole("searchbox", { name: "Поиск в фильтре" });
    expect(document.activeElement).toBe(search);
    await user.type(search, "ГАМ");
    expect(within(pop).getAllByRole("checkbox")).toHaveLength(1);
    expect(within(pop).getByRole("checkbox", { name: "Гамма" })).toBeTruthy();
    await user.clear(search);
    expect(
      within(pop)
        .getAllByRole("checkbox")
        .map((c) => c.closest("label")?.textContent),
    ).toEqual(["Альфа", "Бета", "Гамма"]);
    await user.type(search, "яяя");
    expect(within(pop).getByRole("status").textContent).toBe("Ничего не найдено");
  });

  it("кнопки «Сбросить» и «Готово» в панели; Escape и клик вне закрывают с возвратом фокуса", async () => {
    const user = userEvent.setup();
    render(
      intl(
        <div>
          <Harness />
          <button type="button">вне</button>
        </div>,
      ),
    );
    const trigger = screen.getByRole("button", { name: "Регион" });
    await user.click(trigger);
    let pop = document.querySelector("[data-final-pop]") as HTMLElement;
    await user.click(within(pop).getByRole("checkbox", { name: "Бета" }));
    await user.click(within(pop).getByRole("button", { name: "Сбросить" }));
    expect(document.querySelector(".filter-control")?.getAttribute("data-filter-active")).toBe("false");
    expect(document.querySelector("[data-final-pop]")).not.toBeNull();
    await user.click(within(pop).getByRole("button", { name: "Готово" }));
    expect(document.querySelector("[data-final-pop]")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Регион" }));
    pop = document.querySelector("[data-final-pop]") as HTMLElement;
    await user.keyboard("{Escape}");
    expect(document.querySelector("[data-final-pop]")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Регион" }));
    await user.click(screen.getByRole("button", { name: "Регион" }));
    await user.click(screen.getByRole("button", { name: "вне" }));
    expect(document.querySelector("[data-final-pop]")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Регион" }));
    await user.click(screen.getByRole("button", { name: "Регион" }));
    expect(document.querySelector("[data-final-pop]")).toBeNull();
  });
});

describe("Choice (F.choice)", () => {
  function ChoiceHarness({ onChange }: { onChange?: (v: string) => void }) {
    const [value, setValue] = useState("b");
    return (
      <div>
        <Choice
          id="sort"
          value={value}
          options={REGIONS}
          prefix="Сортировка"
          ariaLabel="Сортировка"
          name="sort"
          onChange={(v) => {
            setValue(v);
            onChange?.(v);
          }}
        />
        <button type="button">вне</button>
      </div>
    );
  }

  it("разметка кнопки и скрытого поля", () => {
    render(intl(<ChoiceHarness />));
    const button = document.getElementById("sort") as HTMLElement;
    expect(button.tagName).toBe("BUTTON");
    expect(button.className).toBe("filter-btn");
    expect(button.getAttribute("data-fa")).toBe("choice-open");
    expect(button.getAttribute("data-fv")).toBe("sort");
    expect(button.getAttribute("aria-haspopup")).toBe("listbox");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    // Замечание владельца 06.12.2026: подсказка не повторяет видимую подпись — только при обрезанной подписи.
    expect(button.getAttribute("title")).toBeNull();
    expect(button.getAttribute("aria-label")).toBe("Сортировка");
    const text = button.querySelector<HTMLElement>("span[data-choice-label]")!;
    expect(text.textContent).toBe("Сортировка: Бета");
    fireEvent.pointerEnter(button);
    expect(button.getAttribute("title")).toBeNull();
    Object.defineProperty(text, "scrollWidth", { configurable: true, value: 240 });
    Object.defineProperty(text, "clientWidth", { configurable: true, value: 180 });
    fireEvent.pointerEnter(button);
    expect(button.getAttribute("title")).toBe("Сортировка");
    expect(button.querySelector("svg.filter-chevron")).not.toBeNull();
    const hidden = document.getElementById("sort-value") as HTMLInputElement;
    expect(hidden.type).toBe("hidden");
    expect(hidden.name).toBe("sort");
    expect(hidden.value).toBe("b");
  });

  it("список отсортирован, выбранный отмечен и получает фокус", async () => {
    const user = userEvent.setup();
    render(intl(<ChoiceHarness />));
    await user.click(document.getElementById("sort") as HTMLElement);
    expect(document.getElementById("sort")?.getAttribute("aria-expanded")).toBe("true");
    const list = document.querySelector("[data-final-pop][data-field-choice] .choice-list") as HTMLElement;
    expect(list.getAttribute("role")).toBe("listbox");
    expect(list.getAttribute("aria-label")).toBe("Сортировка");
    const options = within(list).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Альфа", "Бета", "Гамма"]);
    expect(options.map((o) => o.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    expect(options[1].querySelector("i.ph-check")).not.toBeNull();
    expect(options[0].className).toBe("choice-option");
    expect(document.activeElement).toBe(options[1]);
  });

  it("выбор значения закрывает список, вызывает onChange и возвращает фокус", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(intl(<ChoiceHarness onChange={onChange} />));
    await user.click(document.getElementById("sort") as HTMLElement);
    await user.click(screen.getByRole("option", { name: "Гамма" }));
    expect(onChange).toHaveBeenCalledWith("c");
    expect(document.querySelector("[data-final-pop]")).toBeNull();
    expect(document.activeElement).toBe(document.getElementById("sort"));
    expect(document.querySelector("[data-choice-label]")?.textContent).toBe("Сортировка: Гамма");
    expect((document.getElementById("sort-value") as HTMLInputElement).value).toBe("c");
  });

  it("закрывается по Escape (фокус на кнопке) и по клику вне", async () => {
    const user = userEvent.setup();
    render(intl(<ChoiceHarness />));
    const button = document.getElementById("sort") as HTMLElement;
    await user.click(button);
    await user.keyboard("{Escape}");
    expect(document.querySelector("[data-final-pop]")).toBeNull();
    expect(document.activeElement).toBe(button);
    await user.click(button);
    await user.click(screen.getByRole("button", { name: "вне" }));
    expect(document.querySelector("[data-final-pop]")).toBeNull();
  });

  it("клавиатура: стрелка на кнопке открывает, стрелки и Home/End двигают по вариантам, Tab закрывает", async () => {
    const user = userEvent.setup();
    render(intl(<ChoiceHarness />));
    const button = document.getElementById("sort") as HTMLElement;
    button.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.querySelector("[data-final-pop]")).not.toBeNull();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Гамма");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Альфа");
    await user.keyboard("{End}");
    expect(document.activeElement?.textContent).toBe("Гамма");
    await user.keyboard("{Home}");
    expect(document.activeElement?.textContent).toBe("Альфа");
    await user.keyboard("{Tab}");
    expect(document.querySelector("[data-final-pop]")).toBeNull();
    // как в прототипе: фокус сначала уходит на кнопку, затем Tab переводит его к следующему элементу
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "вне" }));
  });

  it("поиск по вариантам: Enter выбирает первый найденный, стрелки уходят в список", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      intl(
        <Choice
          id="r"
          value="a"
          options={REGIONS}
          ariaLabel="Регион"
          searchLabel="Поиск региона"
          onChange={onChange}
        />,
      ),
    );
    await user.click(document.getElementById("r") as HTMLElement);
    const search = screen.getByRole("searchbox", { name: "Поиск региона" });
    expect(document.activeElement).toBe(search);
    await user.type(search, "Б");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Бета"]);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("маркеры, значок и placeholder", () => {
    render(
      intl(
        <Choice
          id="m"
          value=""
          options={REGIONS}
          placeholder="Выберите"
          markers={{ a: "ph ph-star" }}
          iconSvg={<svg data-test="icon" />}
          onChange={() => {}}
        />,
      ),
    );
    expect(document.querySelector("#m [data-choice-label]")?.textContent).toBe("Выберите");
    expect(document.querySelector("#m svg[data-test]")).not.toBeNull();
  });

  it("слушатели снимаются при размонтировании", async () => {
    const user = userEvent.setup();
    const { unmount } = render(intl(<ChoiceHarness />));
    await user.click(document.getElementById("sort") as HTMLElement);
    unmount();
    expect(document.querySelector("[data-final-pop]")).toBeNull();
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("FilterChoice (F.filterChoice)", () => {
  function Wrapper() {
    const [value, setValue] = useState("");
    return (
      <FilterChoice
        id="status"
        label="Статус"
        value={value}
        options={[{ value: "", label: "Все" }, ...REGIONS]}
        onChange={setValue}
      />
    );
  }
  it("кнопка с сводкой, выбор, очистка крестиком в форме диалога", async () => {
    const user = userEvent.setup();
    // C-32: крестик на кнопке остаётся только в формах диалогов, где нет чипов.
    render(intl(<section role="dialog"><Wrapper /></section>));
    const trigger = document.getElementById("status") as HTMLElement;
    expect(trigger.className).toBe("filter-btn filter-selection-trigger");
    expect(trigger.getAttribute("data-fa")).toBe("choice-open");
    expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await user.click(trigger);
    expect(document.querySelector(".filter-popover-summary strong")?.textContent).toBe("Статус");
    await user.click(screen.getByRole("option", { name: "Бета" }));
    const control = document.querySelector(".filter-control") as HTMLElement;
    expect(control.getAttribute("data-filter-active")).toBe("true");
    expect(trigger.getAttribute("aria-label")).toBe("Статус: Бета");
    expect(control.querySelector(".filter-selection-label")?.textContent).toBe("Бета");
    await user.click(control.querySelector(".filter-clear") as HTMLElement);
    expect(control.getAttribute("data-filter-active")).toBe("false");
  });
});

describe("PeriodFilter (F.period) и InlineReset (F.inlineReset)", () => {
  function PeriodHarness({ initial }: { initial?: FilterState }) {
    const [state, setState] = useState<FilterState>(initial ?? { from: "", to: "" });
    return (
      <div>
        <PeriodFilter scope="s" value={state} onChange={(next) => setState({ ...state, ...next })} />
        <FilterChips
          scope="s"
          state={state}
          onRemove={() => {}}
          onClearPeriod={() => setState({ from: "", to: "" })}
          onReset={() => {}}
        />
      </div>
    );
  }
  it("применение периода: сводка с датами dd.MM.yyyy и чип", async () => {
    const user = userEvent.setup();
    render(intl(<PeriodHarness />));
    const trigger = screen.getByRole("button", { name: "Период" });
    expect(trigger.getAttribute("data-fa")).toBe("period");
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    await user.click(trigger);
    expect(document.querySelector(".filter-popover-summary p")?.textContent).toBe("Выбрано: Весь период");
    fireEvent.change(document.getElementById("final-date-from") as HTMLElement, { target: { value: "2026-03-05" } });
    fireEvent.change(document.getElementById("final-date-to") as HTMLElement, { target: { value: "2026-04-01" } });
    await user.click(screen.getByRole("button", { name: "Применить" }));
    expect(document.querySelector("[data-final-pop]")).toBeNull();
    expect(document.querySelector(".filter-control")?.getAttribute("data-filter-active")).toBe("true");
    expect(document.querySelector(".filter-selection-label")?.textContent).toBe("05.03.2026 — 01.04.2026");
    expect(document.querySelector("button.selected-chip")?.textContent).toBe("05.03.2026 — 01.04.2026");
    // C-32: в тулбаре период снимает его чип, у кнопки крестика нет.
    expect(document.querySelector(".filter-clear")).toBeNull();
    await user.click(document.querySelector("button.selected-chip") as HTMLElement);
    expect(document.querySelector(".filter-control")?.getAttribute("data-filter-active")).toBe("false");
    expect(document.querySelector("button.selected-chip")).toBeNull();
  });
  it("начало позже окончания — ошибка, окно остаётся открытым", async () => {
    const user = userEvent.setup();
    render(intl(<PeriodHarness />));
    await user.click(screen.getByRole("button", { name: "Период" }));
    fireEvent.change(document.getElementById("final-date-from") as HTMLElement, { target: { value: "2026-05-01" } });
    fireEvent.change(document.getElementById("final-date-to") as HTMLElement, { target: { value: "2026-04-01" } });
    await user.click(screen.getByRole("button", { name: "Применить" }));
    expect(document.getElementById("final-period-error")?.textContent).toBe(
      "Дата начала должна быть не позже даты окончания",
    );
    expect(document.getElementById("final-period-error")?.getAttribute("role")).toBe("alert");
    expect(document.querySelector("[data-final-pop]")).not.toBeNull();
  });
  it("InlineReset: скрыт и отключён без фильтров, активен с фильтрами", () => {
    const onReset = vi.fn();
    const { rerender } = render(intl(<InlineReset scope="s" active={false} onReset={onReset} />));
    let slot = document.querySelector(".filter-reset-slot") as HTMLElement;
    expect(slot.getAttribute("data-reset-visible")).toBe("false");
    const button = slot.querySelector("button.filter-reset") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("tabindex")).toBe("-1");
    expect(button.getAttribute("aria-hidden")).toBe("true");
    rerender(intl(<InlineReset scope="s" active onReset={onReset} />));
    slot = document.querySelector(".filter-reset-slot") as HTMLElement;
    expect(slot.getAttribute("data-reset-visible")).toBe("true");
    fireEvent.click(slot.querySelector("button.filter-reset") as HTMLElement);
    expect(onReset).toHaveBeenCalled();
    expect(slot.querySelector("button .ph-x")).not.toBeNull();
    expect(slot.querySelector("button span")?.textContent).toBe("Сбросить");
  });
});

describe("выбор и фильтры в панели помечают её изменённой (F.markPanelDirty)", () => {
  // В jsdom нет раскладки: список выбора в теле окна закрывается, если кнопка «ушла» из видимой части
  // `.dialog-body` (`positionFieldChoice`). Тело окна — большое, кнопки — внутри него.
  const rect = Element.prototype.getBoundingClientRect;
  beforeEach(() => {
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const box = this.classList.contains("dialog-body") ? [0, 0, 1000, 1000] : [10, 10, 100, 30];
      const [left, top, right, bottom] = box;
      return { left, top, right, bottom, x: left, y: top, width: right - left, height: bottom - top, toJSON() {} } as DOMRect;
    };
  });
  afterEach(() => {
    Element.prototype.getBoundingClientRect = rect;
    document.getElementById("final-overlay")?.remove();
    document.body.style.overflow = "";
  });

  function Controls() {
    const [sort, setSort] = useState("b");
    const [region, setRegion] = useState<FilterValue[]>([]);
    const [status, setStatus] = useState("");
    const [period, setPeriod] = useState<FilterState>({ from: "", to: "" });
    return (
      <>
        <Choice id="sort" value={sort} options={REGIONS} prefix="Сортировка" ariaLabel="Сортировка" name="sort" onChange={setSort} />
        <Filter id="s|region" label="Регион" options={REGIONS} value={region} onChange={setRegion} />
        <FilterChoice id="status" label="Статус" value={status} options={[{ value: "", label: "Все" }, ...REGIONS]} onChange={setStatus} />
        <PeriodFilter scope="s" value={period} onChange={(next) => setPeriod({ ...period, ...next })} />
      </>
    );
  }

  it("retains decision order and skips an unavailable approval with the keyboard", async () => {
    const user = userEvent.setup(), change = vi.fn();
    render(intl(<Choice id="file-result" value="" ariaLabel="Решение по файлу" sortByLabel={false}
      options={[{ value: "", label: "Выберите решение" }, { value: "verified", label: "Подтверждено", disabled: true },
        { value: "rejected", label: "Отклонено" }]} onChange={change} />));
    await user.click(screen.getByRole("button", { name: "Решение по файлу" }));
    expect(screen.getAllByRole("option").map(el => el.textContent)).toEqual(["Выберите решение", "Подтверждено", "Отклонено"]);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("option", { name: "Отклонено" }));
    await user.keyboard("{Enter}");
    expect(change).toHaveBeenCalledWith("rejected");
  });

  // Начальный фокус панели ставится в кадре анимации — ждём его, чтобы он не увёл фокус из открытого списка.
  const settled = () =>
    vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Закрыть окно"));

  const changes: Array<[string, (user: ReturnType<typeof userEvent.setup>) => Promise<void>]> = [
    [
      "Choice",
      async (user) => {
        await user.click(document.getElementById("sort") as HTMLElement);
        await user.click(screen.getByRole("option", { name: "Гамма" }));
      },
    ],
    [
      "Filter (фасет)",
      async (user) => {
        await user.click(screen.getByRole("button", { name: "Регион" }));
        await user.click(screen.getByRole("checkbox", { name: "Бета" }));
        await user.click(screen.getByRole("button", { name: "Готово" }));
      },
    ],
    [
      "FilterChoice",
      async (user) => {
        await user.click(document.getElementById("status") as HTMLElement);
        await user.click(screen.getByRole("option", { name: "Бета" }));
      },
    ],
    [
      "PeriodFilter",
      async (user) => {
        await user.click(screen.getByRole("button", { name: "Период" }));
        fireEvent.change(document.getElementById("final-date-from") as HTMLElement, { target: { value: "2026-03-05" } });
        await user.click(screen.getByRole("button", { name: "Применить" }));
      },
    ],
  ];

  it.each(changes)("%s в форме панели: закрытие спрашивает подтверждение", async (_, change) => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(intl(<Panel open title="Подписка" onClose={onClose}><form><Controls /></form></Panel>));
    await settled();
    await change(user);
    expect(document.querySelector("[data-final-pop]")).toBeNull();
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog", { name: "Отменить изменения?" })).not.toBeNull();
  });

  it.each(changes)("%s в панели вне формы: закрывается без подтверждения", async (_, change) => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(intl(<Panel open title="Каталог" onClose={onClose}><div><Controls /></div></Panel>));
    await settled();
    await change(user);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each(changes)("%s в форме без панели работает без ошибок", async (_, change) => {
    const user = userEvent.setup();
    render(intl(<form><Controls /></form>));
    await change(user);
    expect(document.querySelector("[data-final-pop]")).toBeNull();
    expect(document.getElementById("final-overlay")?.childElementCount ?? 0).toBe(0);
  });
});

describe("Filter с внешним поиском (OPR-01)", () => {
  const OPTIONS = [
    { value: "a", label: "Альфа" },
    { value: "b", label: "Бета" },
  ];
  it("не фильтрует варианты, поле управляется извне, статус вместо «Ничего не найдено»", async () => {
    const user = userEvent.setup();
    const onQuery = vi.fn();
    const { rerender } = render(
      intl(
        <Filter id="region" label="Регион" options={OPTIONS} value={[]} onChange={() => {}} query={{ value: "зззз", onChange: onQuery }} />,
      ),
    );
    await user.click(screen.getByRole("button", { name: /Регион/ }));
    const search = screen.getByRole("searchbox") as HTMLInputElement;
    expect(search.value).toBe("зззз");
    // Запрос ничему не соответствует, но варианты остаются: отбор делает сервер.
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    await user.type(search, "я");
    expect(onQuery).toHaveBeenCalledWith("ззззя");
    expect(search.value).toBe("зззз");

    rerender(
      intl(
        <Filter id="region" label="Регион" options={[]} value={[]} onChange={() => {}} query={{ value: "", onChange: onQuery }} status="Введите название" />,
      ),
    );
    expect(screen.queryByText("Ничего не найдено")).toBeNull();
    expect(screen.getByText("Введите название")).toBeTruthy();

    rerender(
      intl(
        <Filter id="region" label="Регион" options={OPTIONS} value={[]} onChange={() => {}} query={{ value: "", onChange: onQuery }} status="Загрузка…" />,
      ),
    );
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.getByText("Загрузка…").textContent).toBe("Загрузка…");
  });
  it("без внешнего поиска фильтрация по-прежнему внутри панели", async () => {
    const user = userEvent.setup();
    render(intl(<Filter id="region" label="Регион" options={OPTIONS} value={[]} onChange={() => {}} />));
    await user.click(screen.getByRole("button", { name: /Регион/ }));
    await user.type(screen.getByRole("searchbox"), "бет");
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  });
});
