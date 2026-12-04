import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AssessmentBands } from "@/features/operator-overview/assessment-bands";

import { renderRoute } from "./support/render";

// «Оценка IMBC» (просьба IMBC 03.12.2026, B12): блок «Обзора» — число заводов по пяти диапазонам; диапазон — кнопка
// отбора только у ролей с `imbc_assessment.filter` (у остальных `toggle` не передаётся). Синтетические числа.
const data = { assessed: 9, bands: { "0-20": 0, "20-40": 2, "40-60": 3, "60-80": 3, "80-100": 1 } } as const;
const mount = (toggle?: (band: string) => void, locale: "ru" | "en" | "kk" = "ru", chosen: string[] = []) =>
  renderRoute("/", {
    locale,
    routes: [{ path: "/", element: <AssessmentBands data={data} total={12} chosen={chosen as never} toggle={toggle} preview={() => undefined} error={null} /> }],
  });

describe("«Оценка IMBC» на «Обзоре» (B12)", () => {
  it("пять диапазонов с числом заводов, доля среди оценённых, правило границ и подзаголовок IMBC Assessment", () => {
    mount();
    const block = screen.getByRole("heading", { name: /Оценка IMBC/ }).closest("section")!;
    expect(within(block).getByText("IMBC Assessment")).toBeTruthy();
    const items = within(block).getAllByRole("listitem");
    expect(items.map((item) => item.getAttribute("data-assessment-band"))).toEqual(["0-20", "20-40", "40-60", "60-80", "80-100"]);
    expect(items[1]!.getAttribute("aria-label")).toBe("Диапазон 20–40 %: 2 завода");
    expect(within(block).getByText("С оценкой: 9 из 12")).toBeTruthy();
    expect(within(block).getByText(/20 % — в «20–40 %»/)).toBeTruthy();
    // Without the filter right the bands are not buttons (Operator, Observer).
    expect(within(block).queryAllByRole("button")).toEqual([]);
  });

  it("у ролей IMBC диапазон — переключатель отбора", async () => {
    const toggle = vi.fn();
    const { user } = mount(toggle, "en", ["60-80"]);
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(5);
    expect(screen.getByRole("heading", { name: "IMBC Assessment" })).toBeTruthy();
    expect(buttons[3]!.getAttribute("aria-pressed")).toBe("true");
    await user.click(buttons[4]!);
    expect(toggle).toHaveBeenCalledWith("80-100");
  });

  it("казахский текст есть", () => {
    mount(undefined, "kk");
    expect(screen.getByRole("heading", { name: /IMBC бағасы/ })).toBeTruthy();
  });
});
