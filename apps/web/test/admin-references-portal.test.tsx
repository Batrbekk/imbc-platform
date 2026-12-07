// «Система и API → Справочники» по прототипу (ADM-08, ADM-09, ADM-11): панель фильтров, таблица и карточка записи.
import { screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";

import en from "../messages/en.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const user = { id: id(1), email: "admin@imbc.local", fullName: "Synthetic Admin", role: "administrator", organizationId: id(2), organizationType: "imbc", locale: "en" };
const entry = (n: number, name: string, extra: Record<string, unknown> = {}) => ({
  id: id(100 + n), code: "T" + n, parentCode: null, names: { kk: name, ru: name, en: name }, mandatory: null, customNameAllowed: false, sortOrder: n, retiredAt: null, ...extra,
});
const page = (code: string, items: unknown[]) => ({
  dictionary: { code, closed: false, mandatoryApplicable: code === "certificate_type", parentDictionary: code === "commodity_type" ? "commodity_group" : null, active: items.length, retired: 0 },
  items, total: items.length, page: 1, pageSize: 50,
});

it("ADM-08/09: filter panel, Name / Group / Status table and the entry card; the mandatory switch stays for certificate types", async () => {
  const api = stubApi({
    "GET /api/auth/me": { body: { user, gates: { mfa: true, responsibility: true }, homePath: "/admin/overview", otpDelivery: "email" } },
    "GET /api/v1/admin/portal/operators": { body: { items: [] } },
    "GET /api/v1/dictionaries/certificate_type/entries": { body: page("certificate_type", [entry(1, "ISO 9001", { mandatory: true })]) },
    "GET /api/v1/dictionaries/commodity_type/entries": { body: page("commodity_type", [entry(2, "Synthetic valves", { parentCode: "A" })]) },
    "GET /api/v1/org-chart-sample": { body: { current: null } },
  });
  const { user: person } = renderRoute("/admin/system?tab=references", { locale: "en" });
  const p = en.portalReferences, r = en.references;
  // Прототип (`adminDir: { kind: "types" }`): вкладка открывается на видах продукции; код значения — только в карточке.
  await screen.findByRole("button", { name: "Synthetic valves" });
  expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([p.name, r.group, p.status, expect.any(String)]);
  expect(screen.getByRole("button", { name: p.add })).toBeTruthy();
  await person.click(screen.getByRole("button", { name: "Synthetic valves" }));
  const card = within(await screen.findByRole("dialog", { name: "Synthetic valves" }));
  expect(card.getByText(r.list.commodity_type)).toBeTruthy();
  expect(card.getByText("A")).toBeTruthy();
  expect(card.getByText(p.active)).toBeTruthy();
  await person.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await person.click(screen.getByRole("button", { name: r.listLabel }));
  await person.click(await screen.findByRole("option", { name: r.list.certificate_type }));
  await screen.findByRole("button", { name: "ISO 9001" });
  expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([p.name, r.mandatory, p.status, expect.any(String)]);
  expect(screen.getByRole("button", {name:r.actions.replace("{code}", "ISO 9001")})).toBeTruthy();
  expect(screen.getByRole("switch", { name: `${r.mandatory}: ISO 9001` })).toBeTruthy();
  await waitFor(() => expect(window.location.search).toContain("list=certificate_type"));
  expect(api.mock.calls.some(([url]) => String(url).includes("/v1/dictionaries/commodity_type/entries?status=active&page=1"))).toBe(true);
});
