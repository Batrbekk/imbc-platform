import { screen, within, waitFor } from "@testing-library/react";
import { it, expect } from "vitest";
import { renderRoute } from "./support/render";
import { mockSmallScreen } from "./support/media";
import { stubApi } from "./support/api";
import en from "../messages/en.json";
const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0"),
  actor = {
    user: {
      id: id(1),
      organizationId: id(2),
      organizationType: "imbc",
      role: "administrator",
      locale: "en",
      email: "admin-content@qa.local",
    },
    portalForecastDocuments: true,
    gates: { mfa: true, responsibility: true },
  };
it("ADM-04: mobile navigation opens each real scoped workspace without upload, publication or edit controls", async () => {
  mockSmallScreen(true);
  const calls = stubApi({
    "GET /api/auth/me": { body: actor },
    "GET /api/v1/admin/nda/versions": { body: { items: [], nextBeforeVersion: null } },
    "GET /api/v1/admin/help": { body: { items: [], supportEmail: null, contactVersion: 0 } },
    "GET /api/v1/admin/news": { body: { items: [], total: 0, offset: 0, limit: 20 } },
    "GET /api/v1/admin/forecast/editions": { body: { current: null, items: [], total: 0, offset: 0 } },
    "GET /api/v1/admin/forecast/versions": { body: { reviewer: { expectedAccountId: id(1), expectedOrganizationId: id(2) }, rows: [], nextBefore: null } },
  });
  const { user, router } = renderRoute("/admin/content/news", { locale: "en" });
  // P1-10 (решение владельца 05.12.2026): «Прогноз спроса» — первая вкладка, как в прототипе.
  expect(within(await screen.findByRole("tablist", { name: "Content" })).getAllByRole("tab").map((tab) => tab.textContent))
    .toEqual(["Demand Forecast", "NDA Versions", "Help Center", "News"]);
  for (const [tab, name, path] of [
    ["forecast", "Demand Forecast", "/admin/content/forecast"],
    ["nda", "NDA Versions", "/admin/nda"],
    ["help", "Help Center", "/admin/content/help"],
    ["news", "News", "/admin/content/news"],
  ] as const) {
    const strip = await screen.findByRole("tablist", { name: "Content" });
    await user.click(within(strip).getByRole("tab", { name }));
    await waitFor(() => expect(router.state.location.pathname).toBe(path));
    const current = await screen.findByRole("tablist", { name: "Content" });
    expect(within(current).getByRole("tab", { name }).getAttribute("aria-selected")).toBe("true");
    const evidence = {
      forecast: '[data-publication="forecast"]',
      nda: '[data-cabinet-result="nda-versions"]',
      help: '[data-cabinet-result="admin-help"]',
      news: '[data-cabinet-result="admin-news"]',
    }[tab];
    await waitFor(() => expect(document.querySelector(evidence)).toBeTruthy());
    // On a phone the forecast is read only: no import of a new version (NFR-14).
    if (tab === "forecast") expect(screen.queryByRole("button", { name: en.portalForecastEditions.import })).toBeNull();
    if (tab === "news") expect(screen.queryByRole("button", { name: en.portalNews.add })).toBeNull();
  }
  expect(calls.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
});
