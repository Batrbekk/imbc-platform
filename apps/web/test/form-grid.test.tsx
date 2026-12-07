// Компоновка форм (правило дизайнера, QA 02.12.2026): сетка полей на 1, 2 и 3 колонки, ячейка на всю ширину и
// числовое поле без стрелок, без прокрутки колесом и с единицей суффиксом.
import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FormGrid, FormGridFull, NumberInput } from "@/portal/ui/form-grid";
import { formGridClass, formGridFull } from "@/portal/ui/form-grid-class";

describe("FormGrid", () => {
  it("sets 1, 2 or 3 columns, the narrow form and a full-width cell", () => {
    expect(formGridClass(1)).toBe("form-grid");
    expect(formGridClass(2)).toBe("form-grid form-grid--2");
    expect(formGridClass(3, true)).toBe("form-grid form-grid--3 form-grid--narrow");
    const { container } = render(
      <FormGrid cols={3} className="extra">
        <div>a</div>
        <FormGridFull>wide</FormGridFull>
      </FormGrid>,
    );
    const grid = container.firstElementChild!;
    expect(grid.className).toBe("form-grid form-grid--3 extra");
    expect(grid.getAttribute("data-form-grid")).toBe("3");
    expect(screen.getByText("wide").className).toBe(formGridFull);
  });

  it("collapses two, three and four columns to one at 768 px and spans the full cell across the row", () => {
    const css = readFileSync(join(process.cwd(), "src/components/app/form-grid.css"), "utf8");
    expect(css).toMatch(/\.form-grid--2\s*\{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
    expect(css).toMatch(/\.form-grid--3\s*\{\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/);
    expect(css).toMatch(/\.form-grid--4\s*\{\s*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);/);
    expect(css).toMatch(/@media \(max-width: 768px\)\s*\{\s*\.form-grid--2,\s*\.form-grid--3,\s*\.form-grid--4\s*\{\s*grid-template-columns: minmax\(0, 1fr\);/);
    expect(css).toMatch(/\.form-grid > \.form-grid__full\s*\{\s*grid-column: 1 \/ -1;/);
    expect(css).toMatch(/input\[type="number"\]::-webkit-inner-spin-button/);
  });
});

describe("NumberInput", () => {
  it("drops focus on the mouse wheel so the value does not change, and calls the caller's handler", () => {
    const onWheel = vi.fn();
    render(<NumberInput aria-label="Workshops" defaultValue={3} onWheel={onWheel} />);
    const input = screen.getByRole("spinbutton", { name: "Workshops" });
    input.focus();
    expect(document.activeElement).toBe(input);
    fireEvent.wheel(input, { deltaY: 100 });
    expect(document.activeElement).not.toBe(input);
    expect((input as HTMLInputElement).value).toBe("3");
    expect(onWheel).toHaveBeenCalledTimes(1);
  });

  it("shows the unit as a suffix inside the field and keeps decimal text input", () => {
    render(<NumberInput aria-label="Area" type="text" inputMode="decimal" suffix="м²" defaultValue="12.5" />);
    const input = screen.getByRole("textbox", { name: "Area" });
    const group = input.closest('[data-slot="input-group"]')!;
    expect(group).not.toBeNull();
    expect(group.querySelector('[data-align="inline-end"]')!.textContent).toBe("м²");
    expect(input.className).toContain("number-input");
  });
});
