// SYS-01, SYS-02, SYS-03 (пакет дизайнера №2, 06.12.2026): одна геометрия всплывающих поверхностей, одна открытая
// панель, клик по кнопке под панелью, пустой список без listbox, тост не закрывает пагинацию, закрытие списка вверх.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { overlayBounds, placeOverlay, roomyBounds } from "@/lib/overlay-geometry";
import { useOverlayBoundary } from "@/lib/use-overlay-boundary";
import { Choice } from "@/portal/ui/choice";
import { Filter } from "@/portal/ui/filter";
import { ToastStack } from "@/portal/ui/toast";
import { dismissAllToasts, toast, toastLift } from "@/portal/ui/toast-store";

import ru from "../messages/ru.json";

const intl = (node: React.ReactNode) => (
  <IntlProvider locale="ru" messages={ru}>
    {node}
  </IntlProvider>
);

/** Прямоугольник элемента в jsdom (раскладки нет). */
function box(element: Element, top: number, left: number, width: number, height: number) {
  element.getBoundingClientRect = () =>
    ({ top, left, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
}

const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
afterEach(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", offsetWidth);
  act(() => dismissAllToasts());
  cleanup();
  document.getElementById("final-popover")?.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("overlay-geometry (SYS-01)", () => {
  it("снизу, если помещается; иначе вверх, если сверху места больше; высота — по свободному месту", () => {
    const anchor = document.createElement("button");
    document.body.append(anchor);
    box(anchor, 600, 100, 200, 36);
    const bounds = { top: 0, left: 0, right: 1280, bottom: 800 };
    expect(placeOverlay(anchor, 120, 288, bounds)).toMatchObject({ side: "bottom", top: 642, left: 100 });
    // Снизу 800 - 8 - 636 - 6 = 150 px, сверху 600 - 6 - 8 = 586 px: панель в 400 px откидывается вверх.
    const up = placeOverlay(anchor, 400, 288, bounds);
    expect(up.side).toBe("top");
    expect(up.top + 400).toBe(600 - 6);
    // Сверху тоже тесно: сторона с большим местом, высота ограничена им (прокрутка внутри).
    box(anchor, 300, 100, 200, 36);
    const capped = placeOverlay(anchor, 900, 288, bounds);
    expect(capped).toMatchObject({ side: "bottom", maxHeight: 800 - 8 - 336 - 6 });
  });

  it("список полей замечания помещает несколько строк под кнопкой и переворачивается только при тесноте", () => {
    const anchor = document.createElement("button");
    const bounds = { top: 0, left: 0, right: 1152, bottom: 678 }; // низ тела диалога, перед кнопками
    box(anchor, 472, 300, 590, 36);
    expect(placeOverlay(anchor, 480, 590, bounds, 120)).toMatchObject({ side: "bottom", top: 514, maxHeight: 156 });
    box(anchor, 610, 300, 590, 36);
    expect(placeOverlay(anchor, 480, 590, bounds, 120).side).toBe("top");
  });

  it("сдвигается внутрь по горизонтали и не шире области", () => {
    const anchor = document.createElement("button");
    document.body.append(anchor);
    box(anchor, 100, 1200, 40, 32);
    const spot = placeOverlay(anchor, 100, 248, { top: 0, left: 0, right: 1280, bottom: 800 });
    expect(spot.left + spot.width).toBe(1280 - 8);
    expect(placeOverlay(anchor, 100, 2000, { top: 0, left: 0, right: 390, bottom: 800 }).width).toBe(390 - 16);
  });

  it("маленький диалог: при тесноте с обеих сторон поверхность может подняться над шапкой, подвал остаётся границей", () => {
    const anchor = document.createElement("button");
    document.body.append(anchor);
    box(anchor, 400, 300, 400, 36);
    const tight = { top: 340, left: 0, right: 1024, bottom: 520 };
    expect(roomyBounds(anchor, tight, 600)).toMatchObject({ top: 0, bottom: 520 });
    const roomy = { top: 100, left: 0, right: 1024, bottom: 700 };
    expect(roomyBounds(anchor, roomy, 600)).toBe(roomy);
  });

  it("закреплённый подвал диалога и шапка — граница области", () => {
    document.body.innerHTML = `<section role="dialog"><header></header><div class="dialog-body"><button id="a"></button></div><footer><button>Сохранить</button></footer></section>`;
    const dialog = document.querySelector("section")!;
    box(dialog, 50, 200, 880, 700);
    box(dialog.querySelector("header")!, 50, 200, 880, 60);
    box(dialog.querySelector(".dialog-body")!, 110, 200, 880, 570);
    box(dialog.querySelector("footer")!, 680, 200, 880, 70);
    const anchor = document.getElementById("a")!;
    box(anchor, 600, 230, 400, 36);
    expect(overlayBounds(anchor)).toMatchObject({ top: 110, bottom: Math.min(window.innerHeight, 680), left: 200, right: Math.min(window.innerWidth, 1080) });
  });
});

/** Тело диалога с полем у нижнего края и закреплённым подвалом, как «Пригласить пользователя» на 1280×800. */
function DialogWithChoice() {
  const [value, setValue] = useState("operator");
  return (
    <section role="dialog">
      <div className="dialog-body">
        <Choice
          id="role"
          ariaLabel="Роль"
          value={value}
          onChange={setValue}
          options={["operator", "observer", "expert", "director", "administrator", "manufacturer"].map((v) => ({ value: v, label: v }))}
        />
      </div>
      <footer>
        <button type="button">Отмена</button>
        <button type="button">Пригласить</button>
      </footer>
    </section>
  );
}

describe("PopoverPanel (SYS-01)", () => {
  it("у нижнего края тела диалога список откидывается вверх и не заходит в подвал", async () => {
    render(intl(<DialogWithChoice />));
    const dialog = document.querySelector("section")!;
    box(dialog, 60, 200, 880, 680);
    box(dialog.querySelector(".dialog-body")!, 60, 200, 880, 610);
    box(dialog.querySelector("footer")!, 670, 200, 880, 70);
    const trigger = screen.getByRole("button", { name: "Роль" });
    box(trigger, 620, 230, 400, 36);
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.matches("[data-final-pop]") ? Math.min(260, parseFloat(this.style.maxHeight) || 260) : 0;
      },
    });
    await userEvent.click(trigger);
    const pop = document.querySelector<HTMLElement>("#final-popover > [data-final-pop]")!;
    expect(pop.dataset.side).toBe("top");
    const top = parseFloat(pop.style.top);
    expect(top + 260).toBeLessThanOrEqual(620 - 6);
    expect(top).toBeGreaterThanOrEqual(60 + 8);
    expect(parseFloat(pop.style.maxHeight)).toBeLessThanOrEqual(620 - 6 - 68);
  });
});

function Filters() {
  const [a, setA] = useState<Array<string | number>>([]);
  const [b, setB] = useState<Array<string | number>>([]);
  return (
    <>
      <Filter id="region" label="Регион" options={["Алматы", "Астана"]} value={a} onChange={setA} />
      <Filter id="survey" label="Обследование" options={["Пройдено", "Не пройдено"]} value={b} onChange={setB} />
    </>
  );
}
const openTitle = () => document.querySelector("#final-popover [data-final-pop] .faceted-popover-summary strong")?.textContent;

describe("одна открытая панель (SYS-01, видео дизайнера 06.12.2026)", () => {
  it("нажатие на соседний фильтр закрывает открытую панель и открывает нажатую за один клик", async () => {
    render(intl(<Filters />));
    await userEvent.click(screen.getByRole("button", { name: "Регион" }));
    expect(openTitle()).toBe("Регион");
    await userEvent.click(screen.getByRole("button", { name: "Обследование" }));
    expect(document.querySelectorAll("#final-popover [data-final-pop]")).toHaveLength(1);
    expect(openTitle()).toBe("Обследование");
  });

  it("щелчок по неактивной части панели над кнопкой соседнего фильтра адресован этой кнопке", async () => {
    render(intl(<Filters />));
    const survey = screen.getByRole("button", { name: "Обследование" });
    await userEvent.click(screen.getByRole("button", { name: "Регион" }));
    const summary = document.querySelector<HTMLElement>("#final-popover .faceted-popover-summary p")!;
    // Панель «Регион» лежит поверх кнопки «Обследование»: под точкой щелчка — сводка панели, под ней — кнопка.
    document.elementsFromPoint = () => [summary, survey.querySelector("span")!, survey, document.body];
    fireEvent.mouseDown(summary);
    fireEvent.click(summary, { clientX: 500, clientY: 285 });
    expect(openTitle()).toBe("Обследование");
    expect(document.querySelectorAll("#final-popover [data-final-pop]")).toHaveLength(1);
    // Флажок панели остаётся флажком панели, даже если под ним кнопка.
    await userEvent.click(screen.getByRole("button", { name: "Регион" }));
    const checkbox = screen.getByRole("checkbox", { name: "Алматы" });
    document.elementsFromPoint = () => [checkbox, survey, document.body];
    await userEvent.click(checkbox);
    expect(openTitle()).toBe("Регион");
    expect(checkbox).toHaveProperty("checked", true);
  });
});

describe("пустой список (SYS-02)", () => {
  it("поиск без совпадений: listbox нет, одно «Ничего не найдено»; очистка возвращает варианты", async () => {
    render(
      intl(
        <Choice id="kpved" ariaLabel="Коды" searchLabel="Поиск" value="" onChange={() => {}}
          options={[{ value: "1", label: "Арматура" }, { value: "2", label: "Насосы" }]} />,
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: "Коды" }));
    const search = screen.getByRole("searchbox", { name: "Поиск" });
    await userEvent.type(search, "zzz_qa");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Ничего не найдено");
    await userEvent.clear(search);
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(document.activeElement).toBe(search);
  });

  it("фильтр без совпадений показывает общее «Ничего не найдено»", async () => {
    render(intl(<Filters />));
    await userEvent.click(screen.getByRole("button", { name: "Регион" }));
    await userEvent.type(screen.getByRole("searchbox"), "zzz_qa");
    expect(screen.getByRole("status").textContent).toBe("Ничего не найдено");
  });
});

describe("тост и пагинация (SYS-03)", () => {
  it("стопка поднимается над видимыми кнопками пагинации, которые она закрывала", () => {
    document.body.innerHTML = `<div class="pagination"><button id="prev"></button><button id="next"></button></div><div id="stack"></div>`;
    const stack = document.getElementById("stack")!;
    box(stack, 718, 876, 380, 58);
    box(document.getElementById("prev")!, 730, 1180, 28, 28);
    box(document.getElementById("next")!, 730, 1217, 28, 28);
    const lift = toastLift(stack, 0);
    expect(718 + 58 - lift).toBeLessThanOrEqual(730);
    // Пагинация выше стопки — подъёма нет.
    box(document.getElementById("prev")!, 300, 1180, 28, 28);
    box(document.getElementById("next")!, 300, 1217, 28, 28);
    expect(toastLift(stack, 0)).toBe(0);
  });

  it("стопка остаётся внизу справа, если пагинация выше неё или неактивна; подъём — ровно до пересечённой кнопки", () => {
    document.body.innerHTML = `<div class="pagination"><button id="prev" disabled></button><button id="next"></button></div>
      <div inert><div class="pagination"><button id="behind"></button></div></div><div id="stack"></div>`;
    const stack = document.getElementById("stack")!;
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(900);
    // Три уведомления на 1440×900: стопка 599–876.
    box(stack, 599, 1036, 380, 277);
    box(document.getElementById("next")!, 877, 1370, 28, 28);
    box(document.getElementById("prev")!, 877, 1330, 28, 28);
    box(document.getElementById("behind")!, 700, 1300, 28, 28);
    // Стрелки ниже стопки (не пересекаются), выключенная «Предыдущая» и кнопка под модальным окном не поднимают стопку.
    expect(toastLift(stack, 0)).toBe(0);
    box(document.getElementById("prev")!, 600, 1330, 28, 28);
    expect(toastLift(stack, 0)).toBe(0);
    // Активная стрелка в нижних 40 px стопки: подъём ровно на пересечение и зазор 8 px, не на всю высоту окна.
    box(document.getElementById("next")!, 836, 1370, 28, 28);
    expect(toastLift(stack, 0)).toBe(876 - 836 + 8);
    // Пересчёт при уже применённом подъёме даёт то же значение (прямоугольник стопки сдвинут на него).
    box(stack, 599 - 48, 1036, 380, 277);
    expect(toastLift(stack, 48)).toBe(48);
  });

  it("контейнер не перехватывает клики, кнопка закрытия — своя область", () => {
    render(intl(<ToastStack />));
    act(() => toast("Значение скопировано"));
    const close = screen.getByRole("button", { name: ru.portal.shell.close });
    expect(close.closest("#sonner-toast")).not.toBeNull();
    fireEvent.click(close);
    expect(document.querySelector(".portal-toast")).toBeNull();
  });
});


describe("список Base UI у подвала диалога (SYS-01)", () => {
  function DialogWithSelect() {
    return (
      <section role="dialog">
        <div className="dialog-body">
          <Select defaultValue="a">
            <SelectTrigger aria-label="Тип">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {["a", "b", "c", "d", "e"].map((v) => (
                <SelectItem key={v} value={v}>
                  {v}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <footer>
          <button type="button">Сохранить</button>
        </footer>
      </section>
    );
  }

  it("открывается вверх; Escape закрывает, сторона при закрытии не меняется", async () => {
    render(intl(<DialogWithSelect />));
    const dialog = document.querySelector("section")!;
    box(dialog, 60, 200, 880, 680);
    box(dialog.querySelector(".dialog-body")!, 60, 200, 880, 610);
    box(dialog.querySelector("footer")!, 670, 200, 880, 70);
    const trigger = screen.getByRole("combobox", { name: "Тип" });
    box(trigger, 620, 230, 400, 36);
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.matches('[data-slot="select-content"]') ? 200 : 0;
      },
    });
    await userEvent.click(trigger);
    const positioner = () => document.querySelector<HTMLElement>("[data-side]:has([data-slot='select-content'])");
    await vi.waitFor(() => expect(positioner()?.dataset.side).toBe("top"));
    const sides: string[] = [];
    const watch = new MutationObserver(() => {
      const side = positioner()?.dataset.side;
      if (side) sides.push(side);
    });
    watch.observe(document.body, { attributes: true, subtree: true, attributeFilter: ["data-side", "data-closed"] });
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    watch.disconnect();
    expect(sides.every((side) => side === "top")).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });
});

describe("useOverlayBoundary (SYS-01): сторона фиксируется при открытии и не трогается при закрытии", () => {
  let seen: Array<string | undefined> = [];
  function Probe({ open }: { open: boolean }) {
    const [ref, boundary] = useOverlayBoundary<HTMLDivElement>();
    seen.push(boundary?.side);
    return (
      <>
        <button type="button" id="anchor" aria-controls="list" aria-expanded={open}>Тип</button>
        <div ref={ref} {...(open ? { "data-open": "" } : { "data-closed": "" })}>
          <div id="list" />
        </div>
      </>
    );
  }

  it("закрывающийся список (data-closed) сохраняет сторону — смена side во время закрытия вешала страницу", async () => {
    seen = [];
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.id === "list" ? 300 : 0;
      },
    });
    const rect = Element.prototype.getBoundingClientRect;
    const top = Math.min(window.innerHeight, 768) - 60;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.id === "anchor"
        ? ({ top, left: 100, width: 300, height: 36, right: 400, bottom: top + 36, x: 100, y: top, toJSON: () => ({}) } as DOMRect)
        : rect.call(this);
    });
    const view = render(<Probe open />);
    await vi.waitFor(() => expect(seen.at(-1)).toBe("top"));
    view.rerender(<Probe open={false} />);
    document.getElementById("anchor")!.removeAttribute("aria-controls");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(seen.at(-1)).toBe("top");
  });
});
