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
    gates: { mfa: true, responsibility: true },
  };
it("ADM-04: mobile navigation opens each real scoped workspace without upload, publication or edit controls", async () => {
  mockSmallScreen(true);
  const calls = stubApi({
    "GET /api/auth/me": { body: actor },
    "GET /api/v1/admin/forecast/versions": {
      body: { rows: [], nextBefore: null, reviewer: { expectedAccountId: id(1), expectedOrganizationId: id(2) } },
    },
    "GET /api/v1/admin/nda/versions": { body: { items: [], nextBeforeVersion: null } },
    "GET /api/v1/admin/help": { body: { items: [], supportEmail: null, contactVersion: 0 } },
    "GET /api/v1/admin/news": { body: { items: [], total: 0, offset: 0, limit: 20 } },
  });
  const { user, router } = renderRoute("/admin/forecast", { locale: "en" });
  for (const [tab, name, path] of [
    ["forecast", "Demand Forecast", "/admin/forecast"],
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
      forecast: "admin-forecast-versions",
      nda: "nda-versions",
      help: "admin-help",
      news: "admin-news",
    }[tab]!;
    await waitFor(() => expect(document.querySelector('[data-cabinet-result="' + evidence + '"]')).toBeTruthy());
    if (tab === "forecast") expect(screen.queryByLabelText(en.forecastAdmin.book)).toBeNull();
    if (tab === "news") expect(screen.queryByRole("button", { name: en.portalNews.add })).toBeNull();
  }
  expect(calls.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
});
