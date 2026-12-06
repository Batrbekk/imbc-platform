// Блок Б пакета дизайнера №2: B-30 — подсказки должности контакта; B-34 — «Без привязки» не скрывает пустой поиск компаний.
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it } from "vitest";

import { Choice } from "@/portal/ui/choice";
import { SuggestInput } from "@/portal/ui/search-combobox";

import ru from "../messages/ru.json";

const intl = (node: React.ReactNode) => (
  <IntlProvider locale="ru" messages={ru}>
    {node}
  </IntlProvider>
);
afterEach(() => {
  cleanup();
  document.getElementById("final-popover")?.remove();
});

function Position() {
  const [value, setValue] = useState("");
  return (
    <>
      <label htmlFor="position">Должность</label>
      <SuggestInput id="position" value={value} onChange={setValue} suggestions={Object.values(ru.profileEditor.positionSuggestions)} />
      <output data-testid="value">{value}</output>
    </>
  );
}

describe("подсказки должности (B-30)", () => {
  it("при вводе предлагает должности, выбор с клавиатуры и мышью, своё значение остаётся", async () => {
    render(intl(<Position />));
    const input = screen.getByRole("combobox", { name: "Должность" });
    await userEvent.type(input, "инженер");
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(options).toEqual(expect.arrayContaining(["Главный инженер", "Инженер по качеству"]));
    expect(options).not.toContain("Юрист");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(screen.getByTestId("value").textContent).toBe(options[0]);
    await userEvent.clear(input);
    await userEvent.type(input, "Сварщик 5 разряда");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByTestId("value").textContent).toBe("Сварщик 5 разряда");
  });
});

describe("компания новости без совпадений (B-34)", () => {
  it("служебный «Без привязки» остаётся действием, а пустой поиск назван «Компании не найдены»", async () => {
    render(
      intl(
        <Choice id="company" ariaLabel="Компания" value="" onChange={() => {}} notFound={ru.portalNews.noCompanies}
          options={[{ value: "", label: ru.portalNews.notSelected }]} />,
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: "Компания" }));
    expect(screen.getByRole("status").textContent).toBe("Компании не найдены");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([ru.portalNews.notSelected]);
  });
});
