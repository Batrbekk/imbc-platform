import { screen, within, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { renderRoute } from "./support/render";
import { mockSmallScreen } from "./support/media";
import { stubApi } from "./support/api";
import en from "../messages/en.json";
const id = (n: number) => "17000000-0000-4000-8000-" + String(n).padStart(12, "0"),
  t = en.portalNda;
const me = {
  user: {
    id: id(1),
    organizationId: id(2),
    organizationType: "imbc",
    role: "administrator",
    locale: "en",
    email: "nda@editor.local",
  },
  ndaPortalEditor: true,
  gates: { mfa: true, responsibility: true },
  homePath: "/admin/overview",
};
const docs = "/api/v1/admin/nda/documents";
const blank = {
  items: [],
  total: 0,
  active: null,
  activeCounts: { eligible: 6, signed: 4 },
  offset: 0,
  limit: 25,
  currentVersionNumber: 42,
};
it("ADM-10: publish requires all three actual translations and a separate confirmation; old history stays accessible", async () => {
  const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
  let ts: Record<string, unknown> | null = null;
  const originalFetch = stubApi({
    "GET /api/auth/me": { body: me },
    ["GET " + docs]: { body: blank },
    "GET /api/v1/admin/nda/versions": { body: { items: [], nextBeforeVersion: null } },
  });
  const fallback = globalThis.fetch;
  globalThis.fetch = (async (a, init) => {
    const url = new URL(String(a), "http://localhost"),
      p = url.pathname,
      method = init?.method ?? "GET";
    if (p.startsWith(docs + "/") && (method === "PUT" || method === "POST")) {
      const obj = JSON.parse(String(init?.body));
      calls.push({ method, body: obj });
      expect(new Headers(init?.headers).get("x-imbc-nda-account")).toBe(me.user.id);
      if (method === "PUT")
        ts = {
          ...obj,
          id: p.split("/").at(-1),
          revision: 1,
          state: "draft",
          versionNumber: null,
          updatedAt: "2026-11-11T12:00:00.000Z",
        };
      return Response.json(
        method === "PUT" ? ts : { ...ts, state: "active", versionNumber: 43, validFrom: "2026-11-11", revision: 2 },
      );
    }
    return fallback(a, init);
  }) as typeof fetch;
  const { user } = renderRoute("/admin/nda", { locale: "en" });
  await user.click(await screen.findByRole("button", { name: t.newNda }));
  const dialog = () => screen.getByRole("dialog");
  await user.clear(within(dialog()).getByLabelText(t.number));
  await user.type(within(dialog()).getByLabelText(t.number), "QA-42");
  await user.type(within(dialog()).getByRole("textbox", { name: t.text }), "English QA");
  await user.click(within(dialog()).getByRole("button", { name: t.publish }));
  expect(calls).toHaveLength(0);
  expect((await screen.findByRole("alert")).textContent).toContain(t.contentError);
  await user.click(within(dialog()).getByRole("tab", { name: "ҚАЗ" }));
  await user.type(within(dialog()).getByRole("textbox", { name: t.text }), "Қазақша");
  await user.click(within(dialog()).getByRole("tab", { name: "РУС" }));
  await user.type(within(dialog()).getByRole("textbox", { name: t.text }), "Русский");
  // QA-20: editing a single locale does not copy its text to either of the other tabs.
  await user.click(within(dialog()).getByRole("tab", { name: "ҚАЗ" }));
  const kazakh = within(dialog()).getByRole("textbox", { name: t.text });
  expect((kazakh as HTMLTextAreaElement).value).toBe("Қазақша");
  await user.clear(kazakh);
  await user.type(kazakh, "Қазақша v2");

  await user.click(within(dialog()).getByRole("button", { name: t.publish }));
  const confirm = await screen.findByRole("alertdialog");
  expect(calls.filter((v) => v.method === "POST")).toHaveLength(0);
  await user.click(within(confirm).getByRole("button", { name: t.confirm }));
  await waitFor(() => expect(calls.map((v) => v.method)).toEqual(["PUT", "POST"]));
  expect(calls[0]?.body.texts).toEqual({ ru: "Русский", kk: "Қазақша v2", en: "English QA" });
  expect(calls[1]?.body).toMatchObject({ revision: 1, previousVersionNumber: 42, operationKey: expect.any(String) });
  expect(originalFetch.mock.calls.some(([url]) => String(url).includes("/nda/versions"))).toBe(true);
});
const translations = { en: "Exact English body", ru: "Точный русский текст", kk: "Қазақша" };
const placeholders = {
  kk: "УАҚЫТША МӘТІН — құжат",
  ru: "ВРЕМЕННЫЙ ТЕКСТ — документ",
  en: "PLACEHOLDER — document",
};
const combined = Object.values(placeholders).join("\n\n");
const repeated = (text: string) => ({ en: text, ru: text, kk: text });
it.each([
  { name: "separate translations", stored: translations, shown: translations },
  { name: "duplicated trilingual placeholder", stored: repeated(combined), shown: placeholders },
  { name: "verbatim legal original", stored: repeated("IMBC NDA § 1"), shown: repeated("IMBC NDA § 1") },
])("ADM-10 / QA-20: phone reads $name without changing the publication", async ({ stored, shown }) => {
  mockSmallScreen(true);
  const summary = {
    id: id(3),
    label: "QA-43",
    revision: 2,
    state: "active",
    versionNumber: 43,
    validFrom: "2026-11-11",
    validUntil: null,
    updatedAt: "2026-11-11T12:00:00.000Z",
    requireReacceptance: true,
    signed: 4,
    author: null,
  };
  const {
    id: editionId,
    label,
    revision,
    state,
    versionNumber,
    validFrom,
    validUntil,
    updatedAt,
    requireReacceptance,
  } = summary;
  const rest = {
    id: editionId,
    label,
    revision,
    state,
    versionNumber,
    validFrom,
    validUntil,
    updatedAt,
    requireReacceptance,
  };
  const calls = stubApi({
    "GET /api/auth/me": { body: me },
    ["GET " + docs]: { body: { ...blank, items: [summary], active: summary, currentVersionNumber: 43, total: 1 } },
    ["GET " + docs + "/" + summary.id]: {
      body: { ...rest, texts: stored, notes: "" },
    },
    "GET /api/v1/admin/nda/versions": { body: { items: [], nextBeforeVersion: null } },
  });
  const { user } = renderRoute("/admin/nda", { locale: "en" });
  const list = await screen.findByRole("list", { name: t.ndaTable });
  await user.click(within(list).getByRole("button", { name: "QA-43" }));
  const text = await screen.findByRole("tabpanel");
  expect(text.textContent).toBe(shown.en);
  await user.click(screen.getByRole("tab", { name: "РУС" }));
  expect(text.textContent).toBe(shown.ru);
  await user.click(screen.getByRole("tab", { name: "ҚАЗ" }));
  expect(text.textContent).toBe(shown.kk);
  expect(screen.queryByRole("button", { name: t.newNda })).toBeNull();
  expect(screen.queryByRole("button", { name: t.publish })).toBeNull();
  expect(calls.mock.calls.every(([, i]) => !i?.method || i.method === "GET")).toBe(true);
});
