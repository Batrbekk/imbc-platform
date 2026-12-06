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

it("B-01: the copy of a v1 with one unsplit text puts it on RU only and marks KK and EN for manual entry; the saved draft reopens the same", async () => {
  // B-01 (replaces P2-19 wave 2): one source is no longer copied into the three fields. A long body survives whole.
  const original = ["Synthetic first agreement — paragraph one.", "Synthetic first agreement — paragraph two. " + "x".repeat(6000)].join("\n\n");
  const draftId = id(777);
  let saved: { revision: number; label: string; texts: { ru: string; kk: string; en: string }; notes: string; requireReacceptance: boolean; validFrom: string | null; validUntil: string | null } | null = null;
  const at = "2026-12-05T10:00:00.000Z";
  const edition = () => ({ ...saved!, id: draftId, state: "draft", versionNumber: null, updatedAt: at });
  const api = stubApi({
    "GET /api/auth/me": { body: { user, gates: { mfa: true, responsibility: true }, homePath: "/admin/overview", otpDelivery: "email", ndaPortalEditor: true } },
    "GET /api/v1/admin/nda/versions": {
      body: { items: [{ ...version(1, true, "2026-11-13T10:00:00.000Z"), publishedBy: null, publishedByName: null }], nextBeforeVersion: null },
    },
    "GET /api/v1/admin/nda/documents": () =>
      new Response(
        JSON.stringify({
          items: saved
            ? [{ id: draftId, revision: saved.revision, label: saved.label, state: "draft", versionNumber: null, requireReacceptance: false, validFrom: null, validUntil: null, updatedAt: at, signed: 0, author: "Synthetic Admin" }]
            : [],
          active: null,
          activeCounts: { signed: 3, eligible: 14 },
          currentVersionNumber: 1,
          total: saved ? 1 : 0,
          offset: 0,
          limit: 25,
        }),
        { headers: { "content-type": "application/json" } },
      ),
    "GET /api/v1/admin/nda/versions/1": { body: { ...version(1, true, "2026-11-13T10:00:00.000Z"), publishedBy: null, body: original } },
  });
  const base = api.getMockImplementation()!;
  api.mockImplementation(async (input, init) => {
    const url = new URL(String(input), window.location.origin);
    if (url.pathname.startsWith("/api/v1/admin/nda/documents/")) {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        saved = { ...body, revision: body.revision + 1 };
        return new Response(JSON.stringify({ ...edition(), id: url.pathname.split("/").pop() }), { headers: { "content-type": "application/json" } });
      }
      if (url.pathname.endsWith(draftId)) return new Response(JSON.stringify(edition()), { headers: { "content-type": "application/json" } });
    }
    return base(input, init);
  });
  const { user: person } = renderRoute("/admin/nda", { locale: "en" });
  const t = en.portalNda;
  await screen.findByRole("table");
  await person.click(screen.getByRole("button", { name: t.basedOn.replace("{version}", "v1") }));
  let dialog = await screen.findByRole("dialog");
  const texts = async () => {
    const out: string[] = [];
    for (const tab of [/ҚАЗ/, /РУС/, /ENG/]) {
      await person.click(await within(dialog).findByRole("tab", { name: tab }));
      out.push((within(dialog).getByRole("textbox", { name: t.text }) as HTMLTextAreaElement).value);
    }
    return out;
  };
  expect(await texts()).toEqual(["", original, ""]);
  const note = within(dialog).getByRole("note");
  expect(note.textContent).toBe(t.legacySource.replace("{tab}", "РУС") + " " + t.legacyManual.replace("{languages}", "ҚАЗ, ENG"));
  await person.click(within(dialog).getByRole("button", { name: t.saveDraft }));
  expect(await screen.findByText(t.saved)).toBeTruthy();
  const put = api.mock.calls.find(([, init]) => init?.method === "PUT");
  expect(JSON.parse(String(put![1]!.body)).texts).toEqual({ ru: original, kk: "", en: "" });
  // Reopen the stored draft: the texts come back from the server unchanged.
  await person.click(await screen.findByRole("button", { name: t.editDraft }));
  dialog = await screen.findByRole("dialog");
  expect(await texts()).toEqual(["", original, ""]);
});

// The stand's temporary v1: a Kazakh, a Russian and an English paragraph stored as one body (synthetic text here).
const trilingual = [
  "УАҚЫТША МӘТІН — синтетикалық келісім.",
  "Екінші абзац.",
  "ВРЕМЕННЫЙ ТЕКСТ — синтетическое соглашение.",
  "PLACEHOLDER — synthetic agreement.",
].join("\n\n");
const legacyApi = () =>
  stubApi({
    "GET /api/auth/me": { body: { user: { ...user, locale: "ru" }, gates: { mfa: true, responsibility: true }, homePath: "/admin/overview", otpDelivery: "email", ndaPortalEditor: true } },
    "GET /api/v1/admin/nda/versions": {
      body: { items: [version(2, true, "2026-11-13T10:00:00.000Z"), version(1, false, "2026-06-16T10:00:00.000Z")], nextBeforeVersion: null },
    },
    "GET /api/v1/admin/nda/documents": {
      body: { items: [], active: null, activeCounts: { signed: 4, eligible: 6 }, currentVersionNumber: 2, total: 0, offset: 0, limit: 25 },
    },
    "GET /api/v1/admin/nda/versions/1": { body: { ...version(1, false, "2026-06-16T10:00:00.000Z"), body: trilingual } },
  });

it("B-01: the archived v1 opens in the reader's language, and each translation is a tab of its own", async () => {
  legacyApi();
  const { user: person } = renderRoute("/admin/nda", { locale: "ru" });
  const table = await screen.findByRole("table");
  await person.click(within(table).getByRole("button", { name: "v1" }));
  const dialog = await screen.findByRole("dialog");
  const panel = await within(dialog).findByRole("tabpanel");
  expect(within(dialog).getByRole("tab", { name: "РУС" }).getAttribute("aria-selected")).toBe("true");
  expect(panel.textContent).toBe("ВРЕМЕННЫЙ ТЕКСТ — синтетическое соглашение.");
  await person.click(within(dialog).getByRole("tab", { name: "ҚАЗ" }));
  expect(within(dialog).getByRole("tabpanel").textContent).toBe("УАҚЫТША МӘТІН — синтетикалық келісім.\n\nЕкінші абзац.");
  within(dialog).getByRole("tab", { name: "ҚАЗ" }).focus();
  await person.keyboard("{End}");
  expect(within(dialog).getByRole("tabpanel").textContent).toBe("PLACEHOLDER — synthetic agreement.");
});

it("B-01: «Create version based on v1» gives each language its own paragraph of a trilingual v1, without a manual-entry note", async () => {
  const api = stubApi({
    "GET /api/auth/me": { body: { user, gates: { mfa: true, responsibility: true }, homePath: "/admin/overview", otpDelivery: "email", ndaPortalEditor: true } },
    "GET /api/v1/admin/nda/versions": {
      body: { items: [{ ...version(1, true, "2026-11-13T10:00:00.000Z"), publishedBy: null, publishedByName: null }], nextBeforeVersion: null },
    },
    "GET /api/v1/admin/nda/documents": {
      body: { items: [], active: null, activeCounts: { signed: 3, eligible: 14 }, currentVersionNumber: 1, total: 0, offset: 0, limit: 25 },
    },
    "GET /api/v1/admin/nda/versions/1": { body: { ...version(1, true, "2026-11-13T10:00:00.000Z"), publishedBy: null, body: trilingual } },
  });
  const { user: person } = renderRoute("/admin/nda", { locale: "en" });
  const t = en.portalNda;
  await screen.findByRole("table");
  await person.click(screen.getByRole("button", { name: t.basedOn.replace("{version}", "v1") }));
  const dialog = await screen.findByRole("dialog");
  const out: string[] = [];
  for (const tab of [/ҚАЗ/, /РУС/, /ENG/]) {
    await person.click(await within(dialog).findByRole("tab", { name: tab }));
    out.push((within(dialog).getByRole("textbox", { name: t.text }) as HTMLTextAreaElement).value);
  }
  expect(out).toEqual([
    "УАҚЫТША МӘТІН — синтетикалық келісім.\n\nЕкінші абзац.",
    "ВРЕМЕННЫЙ ТЕКСТ — синтетическое соглашение.",
    "PLACEHOLDER — synthetic agreement.",
  ]);
  expect(within(dialog).queryByRole("note")).toBeNull();
  // The archived record is only read: opening the copy writes nothing.
  expect(api.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method && (init as RequestInit).method !== "GET")).toBe(false);
});
