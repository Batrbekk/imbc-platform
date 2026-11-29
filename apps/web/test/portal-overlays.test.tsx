// Меню строки, панель с защитой от потери правок и тосты портала (F.menu, F.panel, F.closePanel, F.toast).
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Button } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";
import { RowMenu } from "@/portal/ui/row-menu";
import { ToastStack } from "@/portal/ui/toast";
import { dismissAllToasts, toast } from "@/portal/ui/toast-store";

import ru from "../messages/ru.json";

// В проекте нет jest-dom: нужные проверки DOM — свои.
declare module "vitest" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface Matchers<R extends void | Promise<void> = void | Promise<void>, T = unknown> {
    toHaveAttribute(name: string, value?: string): R;
    toHaveClass(...names: string[]): R;
    toHaveFocus(): R;
    toHaveTextContent(text: string): R;
    toBeDisabled(): R;
    toBeInTheDocument(): R;
  }
}
expect.extend({
  toHaveAttribute(el: Element, name: string, value?: string) {
    const actual = el.getAttribute(name);
    return { pass: value === undefined ? actual !== null : actual === value, message: () => `${name}: ${actual} (ожидалось ${value})` };
  },
  toHaveClass(el: Element, ...names: string[]) {
    return { pass: names.every((n) => el.classList.contains(n)), message: () => `class="${el.className}", ожидалось ${names.join(" ")}` };
  },
  toHaveFocus(el: Element) {
    return { pass: document.activeElement === el, message: () => `в фокусе ${document.activeElement?.outerHTML.slice(0, 80)}` };
  },
  toHaveTextContent(el: Element, text: string) {
    return { pass: (el.textContent ?? "").includes(text), message: () => `текст «${el.textContent}», ожидалось «${text}»` };
  },
  toBeDisabled(el: HTMLButtonElement) {
    return { pass: el.disabled, message: () => "кнопка не отключена" };
  },
  toBeInTheDocument(el: Element) {
    return { pass: el.isConnected, message: () => "элемента нет в документе" };
  },
});

function intl(node: React.ReactNode) {
  return (
    <IntlProvider locale="ru" messages={ru}>
      {node}
    </IntlProvider>
  );
}

// В jsdom нет раскладки: для ловушки фокуса (как `getClientRects().length` прототипа) считаем элементы видимыми.
const rects = HTMLElement.prototype.getClientRects;
beforeEach(() => {
  HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
});
afterEach(() => {
  HTMLElement.prototype.getClientRects = rects;
  act(() => dismissAllToasts());
  cleanup();
  vi.useRealTimers();
  for (const id of ["final-popover", "final-overlay"]) document.getElementById(id)?.remove();
  document.body.style.overflow = "";
});

describe("RowMenu (F.menu)", () => {
  const select = vi.fn();
  const items = [
    { id: "profile", label: "Открыть профиль", icon: "user", onSelect: select },
    { id: "request", label: "Запросить данные", disabledReason: "Нет доступа", onSelect: vi.fn() },
    { id: "delete", label: "Удалить", danger: true, onSelect: vi.fn() },
  ];
  const view = () => render(intl(<RowMenu name="ООО Ромашка" items={items} />));

  it("кнопка «⋯» открывает меню в #final-popover с разметкой F.menu", async () => {
    view();
    const trigger = screen.getByRole("button", { name: "Действия: ООО Ромашка" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const menu = screen.getByRole("menu", { name: "Действия: ООО Ромашка" });
    expect(menu).toHaveClass("row-menu", "p-1.5");
    expect(menu).toHaveAttribute("data-row-actions");
    expect(menu.parentElement).toHaveAttribute("data-final-pop");
    expect(menu.parentElement?.parentElement).toHaveAttribute("id", "final-popover");
    const [open, disabled, danger] = within(menu).getAllByRole("menuitem");
    expect(open).toHaveAttribute("data-fa", "profile");
    expect(open.querySelector("i.ph.ph-user")).not.toBeNull();
    expect(open).toHaveClass("text-slate-700");
    expect(open).toHaveFocus();
    expect(disabled).toBeDisabled();
    expect(disabled.querySelector("small.block.mt-1.text-slate-500")).toHaveTextContent("Нет доступа");
    expect(danger).toHaveClass("text-red-700");
  });

  it("закрывается по Escape с возвратом фокуса, по выбору и по клику вне", async () => {
    view();
    const trigger = screen.getByRole("button", { name: /Действия/ });
    await userEvent.click(trigger);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();

    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole("menuitem", { name: "Открыть профиль" }));
    expect(select).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();

    await userEvent.click(trigger);
    await userEvent.click(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("повторный щелчок по той же кнопке закрывает меню (sameRow)", async () => {
    view();
    const trigger = screen.getByRole("button", { name: /Действия/ });
    await userEvent.click(trigger);
    await userEvent.click(trigger);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("стрелки, Home и End переходят по доступным пунктам, Tab закрывает меню", async () => {
    view();
    const trigger = screen.getByRole("button", { name: /Действия/ });
    await userEvent.click(trigger);
    const [open, , danger] = screen.getAllByRole("menuitem");
    await userEvent.keyboard("{ArrowDown}");
    expect(danger).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    expect(open).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    expect(danger).toHaveFocus();
    await userEvent.keyboard("{Home}");
    expect(open).toHaveFocus();
    await userEvent.keyboard("{End}");
    expect(danger).toHaveFocus();
    // Tab закрывает меню и ставит фокус на кнопку; дальше браузер сам переводит его по странице.
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("выбор пункта возвращает фокус на кнопку до onSelect: панель из пункта возвращает фокус на неё", async () => {
    function Row() {
      const [panel, setPanel] = useState(false);
      return (
        <>
          <RowMenu name="Р" items={[{ id: "open", label: "Открыть панель", onSelect: () => setPanel(true) }]} />
          <Panel open={panel} title="Из меню" onClose={() => setPanel(false)}>
            <p>тело</p>
          </Panel>
        </>
      );
    }
    render(intl(<Row />));
    const trigger = screen.getByRole("button", { name: /Действия/ });
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole("menuitem"));
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Закрыть окно" })).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("без пунктов меню не открывается", async () => {
    render(intl(<RowMenu name="X" items={[]} />));
    await userEvent.click(screen.getByRole("button", { name: /Действия/ }));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("Panel (F.panel, F.closePanel)", () => {
  function Host({ dirty, onClose, extra }: { dirty?: boolean; onClose: () => void; extra?: object }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Открыть
        </button>
        <Panel
          open={open}
          title="Правка"
          dirty={dirty}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
          footer={
            <>
              <Button label="Отмена" data-fa="close-panel" />
              <Button label="Сохранить" primary type="submit" form="f" />
            </>
          }
          {...extra}
        >
          <form id="f">
            <input aria-label="Поле" />
          </form>
        </Panel>
      </>
    );
  }
  const open = async () => {
    const opener = screen.getByRole("button", { name: "Открыть" });
    opener.focus();
    await userEvent.click(opener);
    // Начальный фокус ставится в кадре анимации — ждём его, чтобы он не пересёк следующий шаг теста.
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Закрыть окно" })).toHaveFocus());
    return opener;
  };

  it("разметка: #final-overlay > .final-backdrop > section.final-dialog с шапкой, телом и подвалом", async () => {
    render(
      intl(
        <Host
          onClose={vi.fn()}
          extra={{ kind: "nda-editor", catalogue: true, subscription: true, profile: true, icon: "file", eyebrow: "Раздел" }}
        />,
      ),
    );
    await open();
    const dialog = screen.getByRole("dialog", { name: "Правка" });
    expect(dialog.tagName).toBe("SECTION");
    expect(dialog).toHaveClass("dialog", "final-dialog", "final-dialog-catalogue", "final-dialog-subscription", "profile-dialog");
    expect(dialog).toHaveAttribute("data-panel-kind", "nda-editor");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-labelledby", "final-panel-title");
    expect(dialog.parentElement).toHaveClass("final-backdrop");
    expect(dialog.parentElement?.parentElement).toHaveAttribute("id", "final-overlay");
    expect(dialog.parentElement?.parentElement?.parentElement).toBe(document.body);
    const header = dialog.querySelector(":scope > header") as HTMLElement;
    expect(header.querySelector("h2#final-panel-title")).toHaveTextContent("Правка");
    expect(header.querySelector("p.text-xs")).toHaveTextContent("Раздел");
    expect(header.querySelector("i.ph-file")).not.toBeNull();
    const close = within(header).getByRole("button", { name: "Закрыть окно" });
    expect(close).toHaveAttribute("data-fa", "close-panel");
    expect(dialog.querySelector(":scope > .dialog-body.final-dialog-body")).not.toBeNull();
    const footer = dialog.querySelector(":scope > footer") as HTMLElement;
    expect(within(footer).getByRole("button", { name: "Отмена" })).toHaveClass("dialog-cancel");
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("роль alertdialog и подвал по умолчанию с кнопкой «Закрыть»", async () => {
    render(
      intl(
        <>
          <Panel open title="T" onClose={vi.fn()} alert>
            <p>текст</p>
          </Panel>
        </>,
      ),
    );
    const dialog = screen.getByRole("alertdialog", { name: "T" });
    expect(dialog).not.toHaveClass("final-dialog-catalogue");
    expect(dialog).not.toHaveAttribute("data-panel-kind");
    const footer = dialog.querySelector(":scope > footer") as HTMLElement;
    expect(within(footer).getByRole("button", { name: "Закрыть" })).toHaveAttribute("data-fa", "close-panel");
  });

  it("при открытии фокус уходит на первую кнопку окна", async () => {
    render(intl(<Host onClose={vi.fn()} />));
    await open();
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Закрыть окно" })).toHaveFocus());
  });

  it("без правок закрывается сразу: кнопка, фон, Escape; фокус и прокрутка возвращаются", async () => {
    const onClose = vi.fn();
    render(intl(<Host onClose={onClose} />));
    const opener = await open();
    await userEvent.click(screen.getByRole("button", { name: "Закрыть окно" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(opener).toHaveFocus();

    await open();
    fireEvent.click(document.querySelector("[data-final-backdrop]")!);
    expect(onClose).toHaveBeenCalledTimes(2);

    await open();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(3);
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(onClose).toHaveBeenCalledTimes(4);
  });

  it("клик внутри окна не закрывает панель", async () => {
    const onClose = vi.fn();
    render(intl(<Host onClose={onClose} />));
    await open();
    await userEvent.click(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();
  });

  describe.each([
    ["кнопка закрытия", () => userEvent.click(screen.getByRole("button", { name: "Закрыть окно" }))],
    ["фон", async () => void fireEvent.click(document.querySelector("[data-final-backdrop]")!)],
    ["Escape", () => userEvent.keyboard("{Escape}")],
  ])("с правками: %s", (_, close) => {
    it("спрашивает подтверждение и не вызывает onClose, пока не подтверждено", async () => {
      const onClose = vi.fn();
      render(intl(<Host dirty onClose={onClose} />));
      const opener = await open();
      await close();
      expect(onClose).not.toHaveBeenCalled();
      const confirm = screen.getByRole("alertdialog", { name: "Отменить изменения?" });
      expect(confirm.parentElement).toHaveAttribute("id", "discard-confirmation");
      expect(confirm.parentElement).toHaveClass("final-backdrop");
      expect(confirm).toHaveClass("dialog", "final-dialog");
      expect(confirm).toHaveAttribute("aria-modal", "true");
      expect(confirm).toHaveAttribute("aria-describedby", "discard-description");
      expect(confirm.querySelector("#discard-description")).toHaveTextContent("Несохранённые изменения будут потеряны");
      const keep = within(confirm).getByRole("button", { name: "Продолжить редактирование" });
      const discard = within(confirm).getByRole("button", { name: "Отменить изменения" });
      expect(discard).toHaveClass("button--destructive");
      expect(keep).toHaveFocus();
      expect(document.querySelector("[data-final-backdrop]")).toHaveAttribute("inert");

      // Escape в подтверждении — «продолжить редактирование»; фокус возвращается туда, где был.
      await userEvent.keyboard("{Escape}");
      expect(screen.queryByRole("alertdialog", { name: "Отменить изменения?" })).toBeNull();
      expect(document.querySelector("[data-final-backdrop]")).not.toHaveAttribute("inert");
      expect(onClose).not.toHaveBeenCalled();
      const closeButton = screen.getByRole("button", { name: "Закрыть окно" });
      expect(closeButton).toHaveFocus();

      await close();
      await userEvent.click(screen.getByRole("button", { name: "Продолжить редактирование" }));
      expect(onClose).not.toHaveBeenCalled();
      expect(closeButton).toHaveFocus();
      expect(screen.getByRole("dialog", { name: "Правка" })).toBeInTheDocument();

      await close();
      await userEvent.click(screen.getByRole("button", { name: "Отменить изменения" }));
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.body.style.overflow).toBe("");
      expect(opener).toHaveFocus();
    });
  });

  it("ввод в форме панели помечает её изменённой, как F.markPanelDirty", async () => {
    const onClose = vi.fn();
    render(intl(<Host onClose={onClose} />));
    await open();
    await userEvent.type(screen.getByLabelText("Поле"), "а");
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog", { name: "Отменить изменения?" })).toBeInTheDocument();
  });

  it("Tab замыкается внутри окна, в подтверждении — внутри подтверждения", async () => {
    render(intl(<Host dirty onClose={vi.fn()} />));
    await open();
    const dialog = screen.getByRole("dialog", { name: "Правка" });
    const buttons = within(dialog).getAllByRole("button");
    buttons.at(-1)!.focus();
    await userEvent.tab();
    expect(buttons[0]).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(buttons.at(-1)).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    const confirm = screen.getByRole("alertdialog");
    const [keep, discard] = within(confirm).getAllByRole("button");
    discard.focus();
    await userEvent.tab();
    expect(keep).toHaveFocus();
  });

  it("при размонтировании открытой панели возвращает прокрутку и убирает окно", async () => {
    const { unmount } = render(intl(<Host onClose={vi.fn()} />));
    await open();
    unmount();
    expect(document.body.style.overflow).toBe("");
    expect(document.querySelector("#final-overlay")?.childElementCount ?? 0).toBe(0);
  });
});

describe("Panel: стек окон, признак изменений", () => {
  const two = (a: () => void, b: () => void) =>
    intl(
      <>
        <Panel open title="Нижнее" onClose={a}>
          <p>a</p>
        </Panel>
        <Panel open title="Верхнее" onClose={b}>
          <p>b</p>
        </Panel>
      </>,
    );

  it("Escape закрывает только верхнее окно; нижнее закрыто для фокуса (inert)", async () => {
    const a = vi.fn();
    const b = vi.fn();
    render(two(a, b));
    const backdrops = document.querySelectorAll("[data-final-backdrop]");
    expect(backdrops[0]).toHaveAttribute("inert");
    expect(backdrops[1]).not.toHaveAttribute("inert");
    await userEvent.keyboard("{Escape}");
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).not.toHaveBeenCalled();
  });

  it("Tab замыкается в верхнем окне, а не во всём #final-overlay", async () => {
    render(two(vi.fn(), vi.fn()));
    const top = screen.getByRole("dialog", { name: "Верхнее", hidden: true });
    const buttons = within(top).getAllByRole("button");
    await vi.waitFor(() => expect(buttons[0]).toHaveFocus()); // начальный фокус в кадре анимации
    buttons.at(-1)!.focus();
    await userEvent.tab();
    expect(buttons[0]).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(buttons.at(-1)).toHaveFocus();
  });

  it("прокрутка: закрытие верхнего оставляет блокировку, закрытие последнего возвращает прежнее значение", () => {
    document.body.style.overflow = "scroll";
    const view = (upper: boolean, lower: boolean) =>
      intl(
        <>
          <Panel open={lower} title="Нижнее" onClose={vi.fn()}>
            <p>a</p>
          </Panel>
          <Panel open={upper} title="Верхнее" onClose={vi.fn()}>
            <p>b</p>
          </Panel>
        </>,
      );
    const { rerender } = render(view(true, true));
    expect(document.body.style.overflow).toBe("hidden");
    rerender(view(false, true));
    expect(document.body.style.overflow).toBe("hidden");
    rerender(view(false, false));
    expect(document.body.style.overflow).toBe("scroll");
  });

  it("размонтирование открытых окон освобождает место в стеке и блокировку", async () => {
    document.body.style.overflow = "scroll";
    const a = vi.fn();
    const first = render(two(a, vi.fn()));
    first.unmount();
    expect(document.body.style.overflow).toBe("scroll");
    // Новое окно снова верхнее и отвечает на Escape: в стеке не осталось чужих записей.
    const b = vi.fn();
    render(intl(<Panel open title="Новое" onClose={b}><p>n</p></Panel>));
    await userEvent.keyboard("{Escape}");
    expect(b).toHaveBeenCalledTimes(1);
  });

  function Form({ dirty }: { dirty?: boolean }) {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Снова
        </button>
        <Panel open={open} title="Форма" dirty={dirty} onClose={() => setOpen(false)}>
          <form>
            <input aria-label="Поле" />
          </form>
        </Panel>
      </>
    );
  }

  it("dirty={false} сильнее набранного текста", async () => {
    render(intl(<Form dirty={false} />));
    await userEvent.type(screen.getByLabelText("Поле"), "а");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("без dirty признак ставится вводом и сбрасывается при повторном открытии", async () => {
    render(intl(<Form />));
    await userEvent.type(screen.getByLabelText("Поле"), "а");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Отменить изменения" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Снова" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("dirty={true} спрашивает подтверждение и без формы", async () => {
    const onClose = vi.fn();
    render(intl(<Panel open title="Без формы" dirty onClose={onClose}><p>x</p></Panel>));
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog", { name: "Отменить изменения?" })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("Panel: вложенные окна и возврат фокуса", () => {
  // Окно B в children окна A: синтетические события React всплывают по дереву React из B в A.
  function Nested({ outer, inner }: { outer: () => void; inner: () => void }) {
    const [open, setOpen] = useState(true);
    return (
      <Panel open title="Внешнее" onClose={outer}>
        <form>
          <input aria-label="Внешнее поле" />
        </form>
        <Panel
          open={open}
          title="Вложенное"
          onClose={() => {
            inner();
            setOpen(false);
          }}
        >
          <form>
            <input aria-label="Вложенное поле" />
          </form>
        </Panel>
      </Panel>
    );
  }

  it("«Закрыть» во вложенном окне закрывает только его", async () => {
    const outer = vi.fn();
    const inner = vi.fn();
    render(intl(<Nested outer={outer} inner={inner} />));
    const dialog = screen.getByRole("dialog", { name: "Вложенное" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Закрыть" }));
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Внешнее" })).toBeInTheDocument();
  });

  it("ввод во вложенном окне не помечает изменённым внешнее", async () => {
    const outer = vi.fn();
    const inner = vi.fn();
    const user = userEvent.setup();
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    render(intl(<Nested outer={outer} inner={inner} />));
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Вложенное поле" });
    await user.click(input);
    // Отложенный первичный фокус выполняется после клика, но до ввода.
    act(() => vi.advanceTimersToNextFrame());
    expect(input).toHaveFocus();
    await user.keyboard("а");
    expect(input.value).toBe("а");
    await user.keyboard("{Escape}");
    const confirmation = screen.getByRole("alertdialog", { name: "Отменить изменения?" });
    expect(inner).not.toHaveBeenCalled();
    expect(outer).not.toHaveBeenCalled();
    await user.click(within(confirmation).getByRole("button", { name: "Отменить изменения" }));
    expect(inner).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "Внешнее" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it("закрытие нижнего окна при открытом верхнем не уводит фокус из верхнего", async () => {
    const view = (lower: boolean, upper: boolean) =>
      intl(
        <>
          <button type="button">Открыть нижнее</button>
          <button type="button">Открыть верхнее</button>
          <Panel open={lower} title="Нижнее" onClose={vi.fn()}>
            <p>a</p>
          </Panel>
          <Panel open={upper} title="Верхнее" onClose={vi.fn()}>
            <p>b</p>
          </Panel>
        </>,
      );
    const { rerender } = render(view(false, false));
    const lowerOpener = screen.getByRole("button", { name: "Открыть нижнее" });
    const upperOpener = screen.getByRole("button", { name: "Открыть верхнее" });
    lowerOpener.focus();
    rerender(view(true, false));
    await vi.waitFor(() => expect(document.activeElement?.closest("[role=dialog]")).toHaveAttribute("aria-labelledby"));
    upperOpener.focus();
    rerender(view(true, true));
    const upper = screen.getByRole("dialog", { name: "Верхнее" });
    await vi.waitFor(() => expect(upper.contains(document.activeElement)).toBe(true));
    rerender(view(false, true));
    expect(upper.contains(document.activeElement)).toBe(true);
    // Верхнее окно в момент закрытия — верхнее: фокус возвращается на открывший его элемент.
    rerender(view(false, false));
    expect(upperOpener).toHaveFocus();
  });
});

describe("toast (F.toast)", () => {
  const stack = () => document.getElementById("sonner-toast") as HTMLElement;
  const fire = (message: string, options?: Parameters<typeof toast>[1]) => act(() => toast(message, options));
  beforeEach(() => {
    vi.useFakeTimers();
    render(intl(<ToastStack />));
  });

  it("контейнер — #sonner-toast.toast-stack с aria-live", () => {
    expect(stack()).toHaveClass("toast-stack");
    expect(stack()).toHaveAttribute("aria-live", "polite");
    expect(stack()).toHaveAttribute("aria-relevant", "additions");
    expect(stack().parentElement).toBe(document.body.firstElementChild);
  });

  it.each([
    [undefined, "success", "check-circle"],
    ["success", "success", "check-circle"],
    ["info", "info", "info"],
    ["warning", "warning", "warning"],
    ["error", "error", "warning-circle"],
  ] as const)("карточка типа %s: data-tone и значок", (type, tone, icon) => {
    fire("Готово", { type });
    const card = stack().firstElementChild as HTMLElement;
    expect(card.tagName).toBe("ARTICLE");
    expect(card).toHaveClass("portal-toast");
    expect(card).toHaveAttribute("data-tone", tone);
    expect(card.firstElementChild).toHaveClass("ph", `ph-${icon}`);
    const copy = card.querySelector(":scope > .portal-toast-copy") as HTMLElement;
    expect(copy.querySelector("strong#sonner-toast-text")).toHaveTextContent("Готово");
    const close = card.querySelector(":scope > button.toast-close.button--ghost") as HTMLElement;
    expect(close).toHaveAttribute("aria-label", "Закрыть");
    expect(close.querySelector("i.ph-x")).not.toBeNull();
  });

  it("неизвестный тип сводится к success; id текста — только у новейшего", () => {
    fire("Первое", { type: "wrong" as never });
    fire("Второе");
    expect(stack().firstElementChild).toHaveAttribute("data-tone", "success");
    expect(stack().querySelectorAll("#sonner-toast-text")).toHaveLength(1);
    expect(stack().querySelector("#sonner-toast-text")).toHaveTextContent("Второе");
  });

  it("исчезает через 6 с, важное — через 10 с", () => {
    fire("Обычное");
    fire("Важное", { important: true });
    act(() => void vi.advanceTimersByTime(5999));
    expect(stack().children).toHaveLength(2);
    act(() => void vi.advanceTimersByTime(1));
    expect(stack().children).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(3999));
    expect(stack().children).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(1));
    expect(stack().children).toHaveLength(0);
  });

  it("не исчезает, пока на нём указатель, и дорабатывает остаток после ухода", () => {
    fire("Привет");
    const card = stack().firstElementChild as HTMLElement;
    act(() => void vi.advanceTimersByTime(4000));
    fireEvent.mouseEnter(card);
    act(() => void vi.advanceTimersByTime(60000));
    expect(stack().children).toHaveLength(1);
    fireEvent.mouseLeave(card, { clientX: -5, clientY: -5 });
    act(() => void vi.advanceTimersByTime(1999));
    expect(stack().children).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(1));
    expect(stack().children).toHaveLength(0);
  });

  it("фокус внутри карточки ставит таймер на паузу", async () => {
    fire("Фокус", { open: vi.fn() });
    const card = stack().firstElementChild as HTMLElement;
    const open = card.querySelector("button.toast-open") as HTMLElement;
    act(() => open.focus());
    act(() => void vi.advanceTimersByTime(60000));
    expect(stack().children).toHaveLength(1);
    act(() => open.blur());
    await act(async () => {}); // focusout возобновляет таймер в микрозадаче
    act(() => void vi.advanceTimersByTime(6000));
    expect(stack().children).toHaveLength(0);
  });

  it("кнопка закрытия убирает карточку; «Открыть» закрывает и вызывает open", () => {
    const open = vi.fn();
    fire("Письмо", { open, openLabel: "Показать" });
    const card = stack().firstElementChild as HTMLElement;
    const link = card.querySelector(".portal-toast-copy > button.toast-open") as HTMLElement;
    expect(link).toHaveTextContent("Показать");
    expect(link.querySelector("i.ph-arrow-right")).not.toBeNull();
    fireEvent.click(link);
    expect(open).toHaveBeenCalledTimes(1);
    expect(stack().children).toHaveLength(0);
    fire("Ещё");
    fireEvent.click(within(stack()).getByRole("button", { name: "Закрыть" }));
    expect(stack().children).toHaveLength(0);
  });

  it("«Открыть» без подписи берёт portal.ui.open; email добавляет значок", () => {
    fire("Письмо", { open: vi.fn(), email: true });
    const card = stack().firstElementChild as HTMLElement;
    expect(card.querySelector("button.toast-open")).toHaveTextContent("Открыть");
    const badge = card.querySelector(".portal-toast-copy > span.notice-email") as HTMLElement;
    expect(badge).toHaveAttribute("title", "Дублировано на email");
    expect(badge.querySelector("i.ph-envelope-simple")).not.toBeNull();
    expect(badge).toHaveTextContent("Email");
  });

  it("одновременно не больше трёх: новая вытесняет самую старую", () => {
    for (const n of ["1", "2", "3", "4"]) fire(n);
    expect([...stack().querySelectorAll("strong")].map((s) => s.textContent)).toEqual(["2", "3", "4"]);
  });

  it("после размонтирования таймеров не остаётся", () => {
    fire("Висит");
    cleanup();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("toast() работает вне React: сообщение ждёт монтирования стека", () => {
    cleanup();
    act(() => toast("До монтирования"));
    render(intl(<ToastStack />));
    expect(stack()).toHaveTextContent("До монтирования");
  });
});
