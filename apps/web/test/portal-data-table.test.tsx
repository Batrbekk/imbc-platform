import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DataTable, SortGlyph } from "@/portal/ui/data-table";
import { EmptyFiltered, EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { Pagination } from "@/portal/ui/pagination";
import { RowMenuButton } from "@/portal/ui/row-menu-button";
import { SearchInput } from "@/portal/ui/search-input";
import { SkeletonCards, SkeletonTable } from "@/portal/ui/skeleton";
import { nextSort, pageRows, tableWidths } from "@/portal/ui/table-layout";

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

type Row = { id: string; name: string; tier: string };
const ROWS: Row[] = [
  { id: "1", name: "Альфа", tier: "A" },
  { id: "2", name: "Бета", tier: "B" },
];
const COLUMNS = [
  { id: "name", header: "Название", cell: (r: Row) => r.name, sortable: true },
  { id: "tier", header: "Уровень", cell: (r: Row) => r.tier, className: "whitespace-nowrap" },
];

function table(props: Partial<React.ComponentProps<typeof DataTable<Row>>> = {}) {
  return render(
    intl(
      <DataTable<Row>
        columns={COLUMNS}
        rows={ROWS}
        rowKey={(r) => r.id}
        empty={<EmptyState icon="table" title="Пусто" />}
        {...props}
      />,
    ),
  );
}

describe("tableWidths (F.table)", () => {
  it("встроенный профиль по склеенным id колонок", () => {
    expect(tableWidths(["name", "classification", "tnved", "kpved", "tier"])).toEqual([34, 26, 14, 14, 12]);
  });
  it("явные ширины с суммой 100 принимаются", () => {
    expect(tableWidths(["a", "b"], [30, 70])).toEqual([30, 70]);
  });
  it("явные ширины с другой суммой, длиной или нулём отвергаются: равные доли с остатком в последней", () => {
    expect(tableWidths(["a", "b", "c"], [30, 30, 30])).toEqual([33.33, 33.33, 33.34]);
    expect(tableWidths(["a", "b"], [100])).toEqual([50, 50]);
    expect(tableWidths(["a", "b"], [0, 100])).toEqual([50, 50]);
    expect(tableWidths(["a", "b"], [Number.NaN, 100])).toEqual([50, 50]);
  });
  it("без профиля — равные доли", () => {
    expect(tableWidths(["a", "b", "c", "d"])).toEqual([25, 25, 25, 25]);
    expect(tableWidths(["a", "b", "c", "d", "e", "f", "g"])).toEqual([14.28, 14.28, 14.28, 14.28, 14.28, 14.28, 14.32]);
  });
});

describe("pageRows (F.pageRows)", () => {
  const list = Array.from({ length: 45 }, (_, i) => i);
  it("отдаёт срез страницы", () => {
    expect(pageRows(list, 2, 20)).toEqual({ rows: list.slice(20, 40), page: 2 });
  });
  it("страница за пределами прижимается к последней, ниже единицы — к первой", () => {
    expect(pageRows(list, 9, 20).page).toBe(3);
    expect(pageRows(list, 3, 20).rows).toEqual(list.slice(40));
    expect(pageRows(list, 0, 20).page).toBe(1);
    expect(pageRows([], 5, 20)).toEqual({ rows: [], page: 1 });
  });
});

describe("nextSort", () => {
  it("новый столбец — по возрастанию, тот же — переключение направления", () => {
    expect(nextSort(undefined, "name")).toEqual({ id: "name", dir: "asc" });
    expect(nextSort({ id: "name", dir: "asc" }, "name")).toEqual({ id: "name", dir: "desc" });
    expect(nextSort({ id: "name", dir: "desc" }, "name")).toEqual({ id: "name", dir: "asc" });
    expect(nextSort({ id: "name", dir: "desc" }, "tier")).toEqual({ id: "tier", dir: "asc" });
  });
});

describe("DataTable (F.table)", () => {
  it("разметка: карточка, прокрутка, таблица, colgroup, шапка и тело", () => {
    const { container } = table();
    const card = container.firstElementChild!;
    expect(card.className).toBe("imbc-card overflow-hidden");
    const scroll = card.firstElementChild!;
    expect(scroll.className).toBe("w-full overflow-x-auto thin-scroll");
    const el = scroll.firstElementChild!;
    expect(el.tagName).toBe("TABLE");
    expect(el.className).toBe("data-table w-full table-fixed border-collapse text-left");
    expect([...container.querySelectorAll("col")].map((c) => c.getAttribute("style"))).toEqual([
      "width: 50%;",
      "width: 50%;",
    ]);
    expect(container.querySelector("thead tr")!.className).toBe(
      "border-b border-border bg-slate-50/80 text-[12px] font-medium text-slate-500",
    );
    expect(container.querySelector("tbody")!.className).toBe("divide-y divide-slate-100 text-[13px] tabular-nums");
  });

  it("ячейки и строки с классами F.td / F.tr; класс колонки дописывается", () => {
    const { container } = table();
    const row = container.querySelector("tbody tr")!;
    expect(row.className).toBe("hover:bg-slate-50/90 transition-colors");
    const cells = row.querySelectorAll("td");
    expect(cells[0]!.className).toBe("py-3.5 px-3.5");
    expect(cells[1]!.className).toBe("py-3.5 px-3.5 whitespace-nowrap");
    expect(cells[0]!.textContent).toBe("Альфа");
  });

  it("заголовок без сортировки: th scope=col с классом, текстом и выравниванием влево", () => {
    const { container } = table();
    const th = container.querySelectorAll("thead th")[1]!;
    expect(th.getAttribute("scope")).toBe("col");
    expect(th.className).toBe("py-3 px-3.5 font-medium whitespace-nowrap");
    expect(th.textContent).toBe("Уровень");
    expect(th.hasAttribute("aria-sort")).toBe(false);
    expect(th.querySelector("button")).toBeNull();
  });

  it("встроенный профиль ширин по id колонок", () => {
    const cols = ["name", "classification", "tnved", "kpved", "tier"].map((id) => ({
      id,
      header: id,
      cell: () => id,
    }));
    const { container } = table({ columns: cols });
    expect([...container.querySelectorAll("col")].map((c) => c.getAttribute("style"))).toEqual(
      ["34", "26", "14", "14", "12"].map((n) => `width: ${n}%;`),
    );
  });

  it("явные columnWidths и запасной расчёт с остатком в последней колонке", () => {
    const a = table({ columnWidths: [30, 70] });
    expect([...a.container.querySelectorAll("col")].map((c) => c.getAttribute("style"))).toEqual([
      "width: 30%;",
      "width: 70%;",
    ]);
    cleanup();
    const b = table({ columnWidths: [30, 30], rowActions: () => null });
    expect([...b.container.querySelectorAll("col")].map((c) => c.getAttribute("style"))).toEqual([
      "width: 33.33%;",
      "width: 33.33%;",
      "width: 33.34%;",
    ]);
  });

  it("сортируемый заголовок: aria-sort, кнопка, подпись, глиф; клик переключает направление", async () => {
    const onSort = vi.fn();
    const { container, rerender } = table({ onSort });
    const th = container.querySelector("thead th")!;
    expect(th.getAttribute("aria-sort")).toBe("none");
    const button = within(th as HTMLElement).getByRole("button");
    expect(button.className).toBe("sort-header-button");
    expect(button.getAttribute("data-sort-active")).toBe("false");
    expect(button.getAttribute("aria-label")).toBe("Сортировать по столбцу Название");
    expect(button.getAttribute("title")).toBe("Название");
    expect(button.firstElementChild!.tagName).toBe("SPAN");
    expect(button.querySelector("svg.sort-glyph")!.getAttribute("data-direction")).toBe("");
    await userEvent.click(button);
    expect(onSort).toHaveBeenLastCalledWith({ id: "name", dir: "asc" });

    rerender(
      intl(
        <DataTable<Row>
          columns={COLUMNS}
          rows={ROWS}
          rowKey={(r) => r.id}
          empty={null}
          sort={{ id: "name", dir: "asc" }}
          onSort={onSort}
        />,
      ),
    );
    const active = container.querySelector("thead th")!;
    expect(active.getAttribute("aria-sort")).toBe("ascending");
    expect(active.querySelector("button")!.getAttribute("data-sort-active")).toBe("true");
    expect(active.querySelector("svg")!.getAttribute("data-direction")).toBe("asc");
    await userEvent.click(active.querySelector("button")!);
    expect(onSort).toHaveBeenLastCalledWith({ id: "name", dir: "desc" });

    rerender(
      intl(
        <DataTable<Row>
          columns={COLUMNS}
          rows={ROWS}
          rowKey={(r) => r.id}
          empty={null}
          sort={{ id: "name", dir: "desc" }}
        />,
      ),
    );
    expect(container.querySelector("thead th")!.getAttribute("aria-sort")).toBe("descending");
  });

  it("последняя колонка «Действия»: заголовок и ячейка с классом row-actions-cell, кнопка меню", () => {
    const { container } = table({
      rowActions: (row) => <RowMenuButton name={row.name} expanded={false} />,
    });
    const headers = container.querySelectorAll("thead th");
    const last = headers[headers.length - 1]!;
    expect(last.getAttribute("scope")).toBe("col");
    expect(last.className).toBe("row-actions-cell");
    expect(last.textContent).toBe("Действия");
    const cell = [...container.querySelectorAll("tbody tr")[0]!.querySelectorAll("td")].at(-1)!;
    expect(cell.className).toBe("row-actions-cell");
    const trigger = cell.querySelector("button")!;
    expect(trigger.className).toBe("button button--ghost row-menu-trigger");
    expect(trigger.getAttribute("aria-label")).toBe("Действия: Альфа");
    expect(container.querySelectorAll("col")).toHaveLength(3);
  });

  it("пустые rows: строка с colSpan и переданным empty", () => {
    const { container } = table({ rows: [], rowActions: () => null });
    const td = container.querySelector("tbody td")!;
    expect(td.getAttribute("colspan")).toBe("3");
    expect(td.textContent).toContain("Пусто");
    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  });

  it("подвал выводится внутри карточки после прокрутки", () => {
    const { container } = table({ footer: <div data-testid="foot">f</div> });
    expect(container.firstElementChild!.lastElementChild).toBe(screen.getByTestId("foot"));
  });

  it("строка без собственного поведения: только классы F.tr", () => {
    const { container } = table();
    const row = container.querySelector("tbody tr")!;
    expect(row.hasAttribute("tabindex")).toBe(false);
    expect(row.hasAttribute("role")).toBe(false);
  });
});

describe("RowMenuButton (F.rowMenuButton)", () => {
  it("атрибуты кнопки меню строки", () => {
    render(intl(<RowMenuButton name="ТОО Ромашка" expanded />));
    const button = screen.getByRole("button");
    expect(button.getAttribute("type")).toBe("button");
    expect(button.hasAttribute("data-row-menu")).toBe(true);
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("title")).toBe("Действия: ТОО Ромашка");
    expect(button.querySelector("i.ph.ph-dots-three")).not.toBeNull();
  });
  it("по умолчанию свёрнута", () => {
    render(intl(<RowMenuButton name="x" />));
    expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("false");
  });
});

describe("SortGlyph (F.sortSvg)", () => {
  it("размер, направление и обе стрелки", () => {
    const { container } = render(<SortGlyph direction="desc" size={14} />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("class")).toBe("sort-glyph");
    expect(svg.getAttribute("data-direction")).toBe("desc");
    expect(svg.getAttribute("width")).toBe("14");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.querySelectorAll("path.sort-arrow")).toHaveLength(2);
  });
});

describe("Pagination (F.pagination)", () => {
  function pager(props: Partial<React.ComponentProps<typeof Pagination>> = {}) {
    const onPage = vi.fn();
    const onPageSize = vi.fn();
    const result = render(
      intl(
        <Pagination scope="cat" page={1} pageSize={20} total={45} onPage={onPage} onPageSize={onPageSize} {...props} />,
      ),
    );
    return { ...result, onPage, onPageSize };
  }

  it("разметка и диапазон", () => {
    const { container } = pager();
    const root = container.firstElementChild!;
    expect(root.className).toBe(
      "pagination px-4 py-3 border-t border-border flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500",
    );
    const range = root.querySelector("span.tabular-nums")!;
    expect(range.textContent).toBe("1–20 из 45 записей");
    expect(root.querySelector("label")!.className).toBe("inline-flex items-center gap-1.5");
    expect(root.querySelector("label")!.textContent).toContain("На странице");
    expect(screen.getByText("1 / 3")).toBeTruthy();
  });

  it("SYS-05, B-35: пустой список — панели нет: ни «0 из 0», ни «1 / 1», ни размера страницы, ни стрелок", () => {
    const { container } = pager({ total: 0 });
    expect(container.firstElementChild).toBeNull();
    expect(screen.queryByText("1 / 1")).toBeNull();
    expect(screen.queryByLabelText("Предыдущая страница")).toBeNull();
    expect(screen.queryByRole("button", { name: "20" })).toBeNull();
  });

  it("SYS-05: один результат — диапазон «1–1», ложного «вперёд» нет", () => {
    const { container } = pager({ total: 1 });
    expect(container.querySelector("span.tabular-nums")!.textContent).toMatch(/^1–1 из 1 /);
    expect((screen.getByLabelText("Следующая страница") as HTMLButtonElement).disabled).toBe(true);
  });

  it("первая страница блокирует «назад», последняя — «вперёд»; конец диапазона обрезается по total", () => {
    const first = pager();
    expect((screen.getByLabelText("Предыдущая страница") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("Следующая страница") as HTMLButtonElement).disabled).toBe(false);
    first.unmount();
    const last = pager({ page: 3 });
    expect((screen.getByLabelText("Предыдущая страница") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByLabelText("Следующая страница") as HTMLButtonElement).disabled).toBe(true);
    expect(last.container.querySelector("span.tabular-nums")!.textContent).toBe("41–45 из 45 записей");
  });

  it("кнопки страниц: data-fa=page, значение и вызов onPage", async () => {
    const { onPage } = pager({ page: 2 });
    const prev = screen.getByLabelText("Предыдущая страница");
    const next = screen.getByLabelText("Следующая страница");
    expect(prev.getAttribute("data-fa")).toBe("page");
    expect(prev.getAttribute("data-fv")).toBe("cat|-1");
    expect(next.getAttribute("data-fv")).toBe("cat|1");
    expect(prev.className).toBe(
      "w-7 h-7 inline-flex items-center justify-center rounded-[6px] border border-border bg-white hover:bg-slate-50 disabled:opacity-30",
    );
    await userEvent.click(next);
    expect(onPage).toHaveBeenLastCalledWith(3);
    await userEvent.click(prev);
    expect(onPage).toHaveBeenLastCalledWith(1);
  });

  it("числа через форматирование локали", () => {
    const { container } = pager({ total: 12345, page: 1, pageSize: 20 });
    const text = container.querySelector("span.tabular-nums")!.textContent!;
    expect(text.replace(/\s/g, " ")).toBe("1–20 из 12 345 записей");
  });

  it("A-20, SYS-05: смена размера — один вызов onPageSize, без второго onPage(1) из устаревшего состояния", async () => {
    const onPageSize = vi.fn();
    const onPage = vi.fn();
    pager({ page: 3, onPage, onPageSize });
    await userEvent.click(screen.getByRole("button", { name: "20" }));
    await userEvent.click(await screen.findByRole("option", { name: "50" }));
    expect(onPageSize).toHaveBeenCalledTimes(1);
    expect(onPageSize).toHaveBeenCalledWith(50);
    expect(onPage).not.toHaveBeenCalled();
  });

  it("страница за пределами прижимается при показе: диапазон, «1 / 1» и блокировка стрелок", () => {
    const { container } = pager({ page: 5, pageSize: 50, total: 45 });
    expect(container.querySelector("span.tabular-nums")!.textContent).toBe("1–45 из 45 записей");
    expect(screen.getByText("1 / 1")).toBeTruthy();
    expect((screen.getByLabelText("Предыдущая страница") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("Следующая страница") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("SearchInput (F.search)", () => {
  it("разметка и ввод", () => {
    const onChange = vi.fn();
    const { container } = render(<SearchInput value="аб" onChange={onChange} placeholder="Поиск по названию" />);
    const root = container.firstElementChild!;
    expect(root.className).toBe("toolbar-search relative w-full sm:w-[280px]");
    expect(root.firstElementChild!.className).toBe(
      "ph ph-magnifying-glass text-[16px] text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none",
    );
    const input = screen.getByRole("searchbox") as HTMLInputElement;
    expect(input.value).toBe("аб");
    expect(input.placeholder).toBe("Поиск по названию");
    expect(input.getAttribute("aria-label")).toBe("Поиск по названию");
    fireEvent.change(input, { target: { value: "абв" } });
    expect(onChange).toHaveBeenCalledWith("абв");
  });
});

describe("состояния: пусто, ничего не найдено, загрузка, ошибка", () => {
  it("EmptyState (F.empty)", () => {
    const { container } = render(intl(<EmptyState icon="newspaper" title="Нет данных" subtitle="Пока пусто" action={<b>go</b>} />));
    const root = container.firstElementChild!;
    expect(root.className).toBe("empty-state px-6 py-12 text-center");
    // P1-№8: значок раздела, не общий `tray` («гора/фото»).
    expect(root.querySelector("i.ph-newspaper")).not.toBeNull();
    expect(root.querySelector("i.ph-tray")).toBeNull();
    expect(root.querySelector("h3")!.textContent).toBe("Нет данных");
    expect(root.querySelector("p")!.textContent).toBe("Пока пусто");
    expect(root.querySelector("div.mt-4.flex.justify-center")!.textContent).toBe("go");
  });
  // P2-16 (QA 02.12.2026): пустое состояние внутри карточки — без значка, текстом строки карточки.
  it("EmptyState variant=inline: без значка, тот же текст у соседних пустых карточек", () => {
    const { container } = render(intl(<EmptyState variant="inline" title="Нет записей" subtitle="Пока пусто" action={<b>go</b>} />));
    const root = container.firstElementChild!;
    expect(root.className).toBe("empty-state empty-state--inline px-5 py-3.5 text-left");
    expect(root.querySelector("i")).toBeNull();
    expect(root.querySelector("h3")).toBeNull();
    expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["Нет записей", "Пока пусто"]);
    expect(root.querySelector("div.mt-3.flex")!.textContent).toBe("go");
  });
  it("EmptyState без действия не рисует контейнер действия", () => {
    const { container } = render(intl(<EmptyState icon="files" title="x" />));
    expect(container.querySelector(".mt-4")).toBeNull();
  });
  it("EmptyFiltered: тексты по умолчанию и сброс", async () => {
    const onReset = vi.fn();
    const { container } = render(intl(<EmptyFiltered scope="cat" onReset={onReset} />));
    expect(screen.getByRole("heading", { name: "Ничего не найдено" })).toBeTruthy();
    expect(container.querySelector("i.ph-magnifying-glass")).not.toBeNull();
    expect(screen.getByText("Измените условия поиска")).toBeTruthy();
    const reset = screen.getByRole("button", { name: "Сбросить фильтры" });
    expect(reset.className).toBe("filter-reset");
    expect(reset.getAttribute("data-fa")).toBe("reset-filters");
    expect(reset.getAttribute("data-fv")).toBe("cat");
    await userEvent.click(reset);
    expect(onReset).toHaveBeenCalledTimes(1);
  });
  it("C-32: EmptyFiltered без onReset — только пояснение, общий сброс остаётся в тулбаре", () => {
    render(intl(<EmptyFiltered scope="cat" />));
    expect(screen.getByRole("heading", { name: "Ничего не найдено" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("ErrorState: значок предупреждения, не общий `tray`", () => {
    const { container } = render(intl(<ErrorState onRetry={() => {}} />));
    expect(container.querySelector("i.ph-warning-circle")).not.toBeNull();
    expect(container.querySelector("i.ph-tray")).toBeNull();
  });
  it("EmptyFiltered: свои заголовок и подсказка", () => {
    render(intl(<EmptyFiltered title="Запросы не найдены" subtitle="Сбросьте фильтры" onReset={() => {}} />));
    expect(screen.getByRole("heading", { name: "Запросы не найдены" })).toBeTruthy();
    expect(screen.getByText("Сбросьте фильтры")).toBeTruthy();
  });
  it("DataTable: пустой rows с фильтром показывает EmptyFiltered, без — EmptyState", () => {
    const onReset = vi.fn();
    const filtered = table({ rows: [], empty: <EmptyFiltered onReset={onReset} /> });
    expect(filtered.container.querySelector(".filter-reset")).not.toBeNull();
    cleanup();
    const plain = table({ rows: [], empty: <EmptyState icon="files" title="Пока нет записей" /> });
    expect(plain.container.querySelector(".filter-reset")).toBeNull();
    expect(screen.getByText("Пока нет записей")).toBeTruthy();
  });

  it("SkeletonTable (F.skeletonTable)", () => {
    const { container } = render(intl(<SkeletonTable rows={2} columns={3} />));
    const root = container.firstElementChild!;
    expect(root.className).toBe("imbc-card skeleton-state");
    expect(root.getAttribute("role")).toBe("status");
    expect(root.getAttribute("aria-label")).toBe("Загрузка…");
    expect(root.getAttribute("aria-busy")).toBe("true");
    const table = root.querySelector("table")!;
    expect(table.className).toBe("data-table skeleton-table");
    expect(table.getAttribute("aria-hidden")).toBe("true");
    expect(table.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(table.querySelectorAll("td > span.skeleton.skeleton-line")).toHaveLength(6);
  });
  it("SkeletonTable по умолчанию: 6 строк, 5 колонок", () => {
    const { container } = render(intl(<SkeletonTable />));
    expect(container.querySelectorAll("tbody tr")).toHaveLength(6);
    expect(container.querySelectorAll("tbody tr:first-child td")).toHaveLength(5);
  });
  it("SkeletonCards (F.skeletonCards)", () => {
    const { container } = render(intl(<SkeletonCards cards={2} />));
    const root = container.firstElementChild!;
    expect(root.className).toBe("skeleton-grid");
    expect(root.getAttribute("role")).toBe("status");
    expect(root.getAttribute("aria-busy")).toBe("true");
    const cards = root.querySelectorAll(".imbc-card.skeleton-card");
    expect(cards).toHaveLength(2);
    expect(cards[0]!.getAttribute("aria-hidden")).toBe("true");
    expect(cards[0]!.querySelectorAll(".skeleton.skeleton-line")).toHaveLength(3);
  });
  it("SkeletonCards по умолчанию — 3 карточки", () => {
    const { container } = render(intl(<SkeletonCards />));
    expect(container.querySelectorAll(".skeleton-card")).toHaveLength(3);
  });

  it("ErrorState (F.errorState): тексты по умолчанию и повтор", async () => {
    const onRetry = vi.fn();
    const { container } = render(intl(<ErrorState onRetry={onRetry} />));
    const root = container.firstElementChild!;
    expect(root.className).toBe("error-retry");
    expect(root.getAttribute("role")).toBe("alert");
    expect(root.querySelector("h3")!.textContent).toBe("Не удалось загрузить данные");
    const retry = screen.getByRole("button", { name: "Повторить" });
    expect(retry.getAttribute("data-fa")).toBe("retry");
    expect(retry.querySelector("i.ph-arrow-clockwise")).not.toBeNull();
    await userEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
  it("ErrorState: свои заголовок и описание", () => {
    render(intl(<ErrorState title="Сбой" description="Попробуйте позже" onRetry={() => {}} />));
    expect(screen.getByRole("heading", { name: "Сбой" })).toBeTruthy();
    expect(screen.getByText("Попробуйте позже")).toBeTruthy();
  });
});
