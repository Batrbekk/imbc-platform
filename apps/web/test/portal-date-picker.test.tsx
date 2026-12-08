import { useState } from "react";
import { fireEvent, screen, within, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DatePicker } from "@/portal/ui/date-picker";
import { renderRoute } from "./support/render";

describe("shared calendar field", () => {
  it("selects a leap day with a keyboard, honours the inclusive limit and submits an ISO day", async () => {
    const save = vi.fn();
    function Form() {
      const [value, set] = useState("2028-02-28");
      return (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save(new FormData(e.currentTarget).get("day"));
          }}
        >
          <label htmlFor="day">Visit</label>
          <DatePicker id="day" name="day" value={value} onValueChange={set} max="2028-02-29" />
          <button>Save</button>
        </form>
      );
    }
    const { user } = renderRoute("/", { locale: "ru", routes: [{ path: "/", element: <Form /> }] });
    await user.click(screen.getByRole("button", { name: "Открыть календарь" }));
    const calendar = within(screen.getByRole("dialog"));
    const day = await calendar.findByRole("button", { name: /28 февраля/i });
    await waitFor(() => expect(document.activeElement).toBe(day));
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(document.activeElement?.getAttribute("data-day")).toBe("2028-02-29"));
    await user.keyboard("{Enter}");
    expect((screen.getByLabelText("Visit") as HTMLInputElement).value).toBe("29.02.2028");
    await user.click(screen.getByText("Save"));
    expect(save).toHaveBeenLastCalledWith("2028-02-29");
    for (const invalid of ["31.02.2028", "01.03.2028"]) {
      fireEvent.change(screen.getByLabelText("Visit"), { target: { value: invalid } });
      await user.click(screen.getByText("Save"));
      expect(save).toHaveBeenCalledTimes(1);
      expect((screen.getByLabelText("Visit") as HTMLInputElement).validity.valid).toBe(false);
    }
  });
});
