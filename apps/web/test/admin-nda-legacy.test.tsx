// ADM-10, прототип «Версии NDA»: опубликованные до редакций версии — строки таблицы «Все версии NDA», без отдельной карточки.
import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";

import en from "../messages/en.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const user = { id: id(1), email: "admin@imbc.local", fullName: "Synthetic Admin", role: "administrator", organizationId: id(2), organizationType: "imbc", locale: "en" };
const version = (n: number, current: boolean, at: string) => ({ id: id(900 + n), versionNumber: n, previousVersionNumber: n > 1 ? n - 1 : null, publishedAt: at, publishedBy: id(1), isCurrent: current });

it("ADM-10: historical versions are rows of “All NDA versions”; the active one carries the signature count and opens its text", async () => {
  stubApi({
    "GET /api/auth/me": { body: { user, gates: { mfa: true, responsibility: true }, homePath: "/admin/overview", otpDelivery: "email", ndaPortalEditor: true } },
    "GET /api/v1/admin/nda/versions": {
      body: { items: [version(2, true, "2026-11-13T10:00:00.000Z"), version(1, false, "2026-06-16T10:00:00.000Z")], nextBeforeVersion: null },
    },
    "GET /api/v1/admin/nda/documents": {
      body: { items: [], active: null, activeCounts: { signed: 4, eligible: 6 }, currentVersionNumber: 2, total: 0, offset: 0, limit: 25 },
    },
    "GET /api/v1/admin/nda/versions/1": { body: { ...version(1, false, "2026-06-16T10:00:00.000Z"), body: "Synthetic earlier agreement text" } },
  });
  const { user: person } = renderRoute("/admin/nda", { locale: "en" });
  const t = en.portalNda;
  const table = await screen.findByRole("table");
  const rows = within(table).getAllByRole("row").slice(1).map((row) => [...row.querySelectorAll("td")].slice(0, 5).map((c) => c.textContent));
  // P2-19: an open interval reads «from …» without a hanging dash; an author without a recorded name is «Not recorded».
  expect(rows).toEqual([
    ["v2", t.active, "from 13.11.2026", "4", t.authorUnrecorded],
    ["v1", t.archived, "16.06.2026 – 13.11.2026", "—", t.authorUnrecorded],
  ]);
  // The separate “Publication history” card of the old screen is gone.
  expect(screen.queryByRole("heading", { name: en.ndaAdmin.history })).toBeNull();
  await person.click(within(table).getByRole("button", { name: "v1" }));
  expect(await screen.findByText("Synthetic earlier agreement text")).toBeTruthy();
});

it("P2-19: «Create version based on v1» opens a new draft with the text of a version published before the editions; the active text is unchanged", async () => {
  const api = stubApi({
    "GET /api/auth/me": { body: { user, gates: { mfa: true, responsibility: true }, homePath: "/admin/overview", otpDelivery: "email", ndaPortalEditor: true } },
    "GET /api/v1/admin/nda/versions": {
      body: { items: [{ ...version(1, true, "2026-11-13T10:00:00.000Z"), publishedBy: null, publishedByName: null }], nextBeforeVersion: null },
    },
    "GET /api/v1/admin/nda/documents": {
      body: { items: [], active: null, activeCounts: { signed: 3, eligible: 14 }, currentVersionNumber: 1, total: 0, offset: 0, limit: 25 },
    },
    "GET /api/v1/admin/nda/versions/1": { body: { ...version(1, true, "2026-11-13T10:00:00.000Z"), publishedBy: null, body: "Synthetic first agreement text" } },
  });
  const { user: person } = renderRoute("/admin/nda", { locale: "en" });
  const t = en.portalNda;
  const table = await screen.findByRole("table");
  const row = within(table).getAllByRole("row")[1]!;
  expect([...row.querySelectorAll("td")].slice(0, 5).map((c) => c.textContent)).toEqual(["v1", t.active, "from 13.11.2026", "3", t.authorPlatform]);
  await person.click(screen.getByRole("button", { name: t.basedOn.replace("{version}", "v1") }));
  const dialog = await screen.findByRole("dialog");
  await person.click(await within(dialog).findByRole("tab", { name: /РУС/ }));
  expect(await within(dialog).findByDisplayValue("Synthetic first agreement text")).toBeTruthy();
  // Opening the draft writes nothing: no PUT, no publication.
  expect(api.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method && (init as RequestInit).method !== "GET")).toBe(false);
});
