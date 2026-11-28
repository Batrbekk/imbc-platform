import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Badge } from "@/portal/ui/badge";
import { Button, GhostButton } from "@/portal/ui/button";
import { Field, inputClass } from "@/portal/ui/field";
import { CompanyLogo } from "@/portal/ui/logo";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Property } from "@/portal/ui/property";
import { Tabs } from "@/portal/ui/tabs";

import ru from "../messages/ru.json";

afterEach(cleanup);

describe("Button (F.btn)", () => {
  it("вторичная по умолчанию", () => {
    render(<Button label="Закрыть" />);
    const button = screen.getByRole("button", { name: "Закрыть" });
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    expect(button.classList).toContain("button--secondary");
    expect(button.classList).toContain("h-9");
    expect(button.classList).toContain("bg-white");
    expect(button.classList).toContain("disabled:opacity-50");
    expect(button.querySelector(":scope > span")?.textContent).toBe("Закрыть");
    expect(button.querySelector("i")).toBeNull();
  });
  it("primary и small", () => {
    render(<Button label="Готово" primary small />);
    const button = screen.getByRole("button");
    expect(button.classList).toContain("button--primary");
    expect(button.classList).toContain("bg-primary");
    expect(button.classList).toContain("h-8");
    expect(button.classList).not.toContain("button--secondary");
  });
  it("danger", () => {
    render(<Button label="Удалить" danger />);
    const button = screen.getByRole("button");
    expect(button.classList).toContain("button--destructive");
    expect(button.classList).toContain("bg-red-600");
  });
  it("значок перед подписью, arrow-right после", () => {
    const { container, rerender } = render(<Button label="A" icon="plus" />);
    expect([...container.querySelector("button")!.children].map((n) => n.tagName)).toEqual(["I", "SPAN"]);
    rerender(<Button label="A" icon="arrow-right" />);
    const kids = [...container.querySelector("button")!.children];
    expect(kids.map((n) => n.tagName)).toEqual(["SPAN", "I"]);
    expect(kids[1].className).toBe("ph ph-arrow-right");
  });
  it("обычные свойства кнопки работают", () => {
    const onClick = vi.fn();
    render(<Button label="X" onClick={onClick} disabled data-fa="close-panel" />);
    const button = screen.getByRole("button");
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("data-fa")).toBe("close-panel");
  });
});

describe("GhostButton (F.ghost)", () => {
  it("значок, aria-label и title", () => {
    render(<GhostButton icon="x" label="Закрыть окно" />);
    const button = screen.getByRole("button", { name: "Закрыть окно" });
    expect(button.getAttribute("title")).toBe("Закрыть окно");
    expect(button.classList).toContain("button--ghost");
    expect(button.classList).toContain("w-8");
    expect(button.children).toHaveLength(1);
    expect(button.firstElementChild?.className).toBe("ph ph-x");
  });
});

describe("Badge (F.badge)", () => {
  it("neutral по умолчанию", () => {
    render(<Badge label="Черновик" />);
    const badge = screen.getByText("Черновик");
    expect(badge.tagName).toBe("SPAN");
    expect(badge.getAttribute("title")).toBe("Черновик");
    expect(badge.classList).toContain("badge--neutral");
    expect(badge.classList).toContain("bg-slate-100");
    expect(badge.classList).toContain("rounded-full");
  });
  it.each([
    ["success", "bg-emerald-50"],
    ["info", "bg-blue-50"],
    ["warning", "bg-amber-50"],
    ["danger", "bg-red-50"],
  ])("тон %s", (tone, bg) => {
    render(<Badge label="x" tone={tone} />);
    const badge = screen.getByText("x");
    expect(badge.classList).toContain(`badge--${tone}`);
    expect(badge.classList).toContain(bg);
  });
  it("неизвестный тон — окраска neutral", () => {
    render(<Badge label="x" tone="weird" />);
    expect(screen.getByText("x").classList).toContain("bg-slate-100");
    expect(screen.getByText("x").classList).toContain("badge--weird");
  });
});

describe("PortalPageTitle (F.title)", () => {
  it("заголовок, подзаголовок и действия", () => {
    const { container } = render(
      <PortalPageTitle title="Реестр" subtitle="Все компании" actions={<button type="button">Экспорт</button>} />,
    );
    const root = container.firstElementChild!;
    expect(root.className).toBe("page-header flex flex-wrap items-center justify-between gap-4");
    expect(root.querySelector("h1.page-title")?.textContent).toBe("Реестр");
    expect(root.querySelector("p.section-subtitle")?.textContent).toBe("Все компании");
    expect(root.children[1].className).toBe("flex flex-wrap items-center gap-2");
    expect(root.children[1].querySelector("button")?.textContent).toBe("Экспорт");
  });
  it("без подзаголовка <p> нет, блок действий остаётся", () => {
    const { container } = render(<PortalPageTitle title="Реестр" />);
    expect(container.querySelector("p")).toBeNull();
    expect(container.querySelectorAll(":scope > div > div")).toHaveLength(2);
  });
});

describe("Property (F.property)", () => {
  const wrap = (ui: React.ReactNode) => (
    <IntlProvider locale="ru" messages={ru}>
      {ui}
    </IntlProvider>
  );
  it("подпись и значение", () => {
    const { container } = render(wrap(<Property label="БИН">123456789012</Property>));
    const [label, value] = [...container.firstElementChild!.children];
    expect(label.className).toBe("text-xs text-slate-500");
    expect(value.className).toBe("text-[13px] font-medium text-slate-900 mt-1 break-words");
    expect(value.textContent).toBe("123456789012");
  });
  it("пусто — «Не указано»", () => {
    render(wrap(<Property label="Сайт">{""}</Property>));
    expect(screen.getByText("Не указано")).toBeTruthy();
  });
});

describe("Field (F.field)", () => {
  it("label for, элемент и подсказка", () => {
    const { container } = render(
      <Field label="БИН" id="bin" hint="12 цифр">
        <input id="bin" className={inputClass} />
      </Field>,
    );
    const root = container.firstElementChild!;
    expect(root.className).toBe("form-field space-y-2");
    const label = root.querySelector("label")!;
    expect(label.getAttribute("for")).toBe("bin");
    expect(label.className).toBe("block text-[13px] font-medium text-slate-800");
    expect([...root.children].map((n) => n.tagName)).toEqual(["LABEL", "INPUT", "P"]);
    expect(root.querySelector("p")?.className).toBe("text-xs text-slate-500 leading-relaxed");
    expect(screen.getByLabelText("БИН").classList).toContain("form-input");
  });
  it("без id и подсказки", () => {
    const { container } = render(<Field label="X">{null}</Field>);
    expect(container.querySelector("label")?.hasAttribute("for")).toBe(false);
    expect(container.querySelector("p")).toBeNull();
  });
});

describe("CompanyLogo (F.logo)", () => {
  it("инициалы без картинки", () => {
    const { container } = render(<CompanyLogo name="ТОО «AMPO»" />);
    const root = container.firstElementChild!;
    expect(root.getAttribute("aria-label")).toBe("ТОО «AMPO»");
    expect(root.classList).toContain("w-8");
    expect(root.querySelector("span[aria-hidden='true']")?.textContent).toBe("A");
    expect(root.querySelector("img")).toBeNull();
  });
  it("крупный логотип с картинкой", () => {
    const { container } = render(<CompanyLogo name="Альфа" logoPath="/logo.png" large />);
    const root = container.firstElementChild!;
    expect(root.classList).toContain("w-16");
    expect(root.classList).toContain("text-lg");
    const img = root.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("/logo.png");
    expect(img.getAttribute("alt")).toBe("Альфа");
    expect(img.className).toBe("absolute inset-0 w-full h-full object-contain bg-white");
    fireEvent.error(img);
    expect(root.querySelector("img")).toBeNull();
  });
  it("пустое имя — тире", () => {
    const { container } = render(<CompanyLogo />);
    expect(container.querySelector("span[aria-hidden='true']")?.textContent).toBe("—");
  });
});

describe("Tabs (F.tabs)", () => {
  const items = [["a", "Первая"], ["b", "Вторая"], ["c", "Третья"]] as const;
  it("разметка", () => {
    render(<Tabs scope="profile" items={items} current="b" />);
    const list = screen.getByRole("tablist", { name: "profile" });
    expect(list.className).toBe("final-tabs");
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    expect(tabs[0].getAttribute("type")).toBe("button");
    expect(tabs[0].parentElement).toBe(list);
  });
  it("клик и стрелки", () => {
    const onChange = vi.fn();
    render(<Tabs scope="s" items={items} current="a" onChange={onChange} />);
    const tabs = screen.getAllByRole("tab");
    fireEvent.click(tabs[2]);
    expect(onChange).toHaveBeenLastCalledWith("c");
    fireEvent.keyDown(tabs[0], { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("c");
    fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("b");
    fireEvent.keyDown(tabs[0], { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith("c");
    expect(document.activeElement).toBe(tabs[2]);
  });
});
