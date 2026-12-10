import { screen, within, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Me } from "@/lib/session";
import { mockSmallScreen } from "./support/media";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const id = "00000000-0000-4000-8000-000000000001",
  org = "00000000-0000-4000-8000-000000000002";
const actor: Me = {
  user: {
    id,
    organizationId: org,
    role: "operator",
    organizationType: "operator",
    email: "personal@exports.local",
    locale: "en",
    fullName: null,
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/dashboard",
};
const at = "2026-11-29T06:00:00.000Z";
it("renders OP-06 from personal data, opens both empty actions, and keeps the saved history separate", async () => {
  const seen: string[] = [];
  stubApi({
    "GET /api/auth/me": { body: actor },
    "GET /api/v1/catalog/subscriptions/workspace": (url) => {
      seen.push(url.searchParams.get("expectedAccountId")!);
      return Response.json({ items: [], total: 0, unfilteredTotal: 0, asOf: at });
    },
    "GET /api/v1/catalog/subscriptions/history": { body: { items: [], total: 0, unfilteredTotal: 0, asOf: at } },
  });
  const { user } = renderRoute("/catalog/subscriptions", { locale: "en" });
  const create = await screen.findByRole("button", { name: /^create subscription$/i });
  expect(create.closest('[data-screen="OP-06"]')).toBeTruthy();
  expect(seen).toContain(id);
  await user.click(create);
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("textbox", { name: /subscription name/i })).toBeTruthy();
  expect(within(dialog).getByText("personal@exports.local")).toBeTruthy();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("tab", { name: /^export history$/i }));
  expect(await screen.findByRole("button", { name: /^new export$/i })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^create subscription$/i })).toBeNull();
});

const row = {
  id: "00000000-0000-4000-8000-000000000004",
  name: "Synthetic sample",
  filters: { q: "sample", sort: "name" },
  format: "csv",
  createdAt: at,
};
const report = {
  ...row,
  source: "once",
  rowCount: 3,
  state: "ready",
  fileId: "00000000-0000-4000-8000-000000000008",
  expiresAt: "2027-01-01T06:00:00.000Z",
};
const sub = {
  ...row,
  period: "weekly",
  state: "active",
  pauseReason: null,
  nextRunAt: "2027-01-01T06:00:00.000Z",
  version: 2,
  groupAndType: "independent",
};
const page = (items: unknown[]) => ({ items, total: items.length, unfilteredTotal: items.length, asOf: at });
const root = "/api/v1/catalog/subscriptions";
const dict = Object.fromEntries(
  ["region", "certificate_type", "commodity_type", "oked"].map((k) => [
    "GET /api/v1/dictionaries/" + k + "/choices",
    { body: { items: [], total: 0, page: 1, pageSize: 100 } },
  ]),
);
const preview = {
  contractVersion: 2,
  rowCount: 3,
  profileCount: 1,
  snapshotTime: at,
  selectionBasis: "visible_verified_products",
};
it.each([
  ["kk", kk],
  ["ru", ru],
  ["en", en],
] as const)("offers read-only mobile cards and a protected personal file in %s", async (locale, messages) => {
  mockSmallScreen(true);
  const t = messages.portalExports;
  const calls = stubApi({
    "GET /api/auth/me": { body: actor },
    ["GET " + root + "/workspace"]: { body: page([sub]) },
    ["GET " + root + "/history"]: { body: page([report]) },
  });
  const { user } = renderRoute("/catalog/subscriptions", { locale });
  const open = await screen.findByRole("button", { name: row.name });
  expect(open.closest("li.mobile-row-card")).toBeTruthy();
  expect(screen.queryByRole("button", { name: t.create })).toBeNull();
  await user.click(open);
  const detail = await screen.findByRole("dialog", { name: t.subDetails });
  expect(within(detail).getByText(actor.user.email)).toBeTruthy();
  expect(within(detail).queryByRole("button", { name: t.edit })).toBeNull();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("tab", { name: t.history }));
  expect(screen.queryByRole("button", { name: t.once })).toBeNull();
  await user.click(await screen.findByRole("button", { name: row.name }));
  const link = within(await screen.findByRole("dialog", { name: t.reportDetails })).getByRole("link", {
    name: t.download,
  });
  const url = new URL(link.getAttribute("href")!, window.location.origin);
  expect(url.origin).toBe(window.location.origin);
  expect(url.pathname).toBe(root + "/files/" + report.fileId + "/content");
  expect(Object.fromEntries(url.searchParams)).toEqual({ expectedAccountId: id, expectedOrganizationId: org });
  expect(calls.mock.calls.some(([, init]) => init?.method && init.method !== "GET")).toBe(false);
});
it("shows a streamed catalogue receipt without offering a second download of an unstored file (QA-15)", async () => {
  const receipt = { ...report, name: "Выгрузка каталога", source: "once", state: "delivered", fileId: null, expiresAt: null };
  stubApi({"GET /api/auth/me":{body: actor}, ["GET "+root+"/workspace"]:{body:page([])}, ["GET "+root+"/history"]:{body:page([receipt])}});
  const {user}=renderRoute("/catalog/subscriptions?tab=history",{locale:"ru"});
  await user.click(await screen.findByRole("button",{name:receipt.name}));
  const details=within(await screen.findByRole("dialog"));
  expect(details.getByText("Скачано")).toBeTruthy();
  expect(details.getByText(receipt.format.toUpperCase())).toBeTruthy();
  expect(details.queryByRole("link",{name:/Скачать/})).toBeNull();
});
it("previews the selected scope, generates a saved CSV and downloads its owner-bound file only", async () => {
  let submitted: Record<string, unknown> | undefined;
  const previews: unknown[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.pathname).toBe(root + "/files/" + report.fileId + "/content");
    expect(new URL(this.href).searchParams.get("expectedAccountId")).toBe(id);
  });
  try {
    stubApi({
      ...dict,
      "GET /api/auth/me": { body: actor },
      ["GET " + root + "/workspace"]: { body: page([]) },
      ["GET " + root + "/history"]: { body: page([]) },
      "POST /api/v1/catalog/exports/preview": (_url, req) => {
        const f = JSON.parse(String(req?.body));
        previews.push(f);
        return Response.json({ ...preview, rowCount: f.q === "sample" ? 3 : 0 });
      },
      ["POST " + root + "/on-demand"]: (_url, req) => {
        submitted = JSON.parse(String(req?.body));
        return Response.json(report);
      },
    });
    const { user } = renderRoute("/catalog/subscriptions", { locale: "en" });
    await screen.findByRole("button", { name: en.portalExports.create });
    await user.click(screen.getByRole("tab", { name: en.portalExports.history }));
    await user.click(await screen.findByRole("button", { name: en.portalExports.once }));
    const panel = await screen.findByRole("dialog", { name: en.portalExports.once });
    const generate = within(panel).getByRole("button", { name: en.portalExports.generate }) as HTMLButtonElement;
    expect(generate.disabled).toBe(true);
    expect((within(panel).getByLabelText(/report name/i) as HTMLInputElement).value).toBe(
      en.portalExports.defaultReport,
    );
    await user.click(within(panel).getByRole("radio", { name: "CSV" }));
    await user.type(within(panel).getByLabelText(en.portalExports.q), "sample");
    await waitFor(() => expect(generate.disabled).toBe(false));
    await user.click(generate);
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(submitted).toEqual({
      expectedAccountId: id,
      expectedOrganizationId: org,
      operationId: expect.any(String),
      name: en.portalExports.defaultReport,
      format: "csv",
      filters: { q: "sample", sort: "name" },
    });
    expect(previews).toContainEqual({ q: "sample", sort: "name" });
  } finally {
    click.mockRestore();
  }
});

it("requests the display language and shows translated filter values instead of storage codes", async () => {
  const seen: string[] = [];
  const labels = { region: { "QA-WEST": "Западный регион" }, updateStatus: { outdated: "Требует обновления" } };
  const projected = {
    ...sub,
    filters: { region: ["QA-WEST"], updateStatus: ["outdated"], sort: "name" },
    filterLabels: labels,
  };
  stubApi({
    "GET /api/auth/me": { body: actor },
    ["GET " + root + "/workspace"]: (url) => {
      seen.push(String(url.searchParams.get("lang")));
      return Response.json(page([projected]));
    },
  });
  const { user } = renderRoute("/catalog/subscriptions", { locale: "ru" });
  expect(await screen.findByText("Западный регион")).toBeTruthy();
  expect(screen.queryByText("QA-WEST")).toBeNull();
  expect(screen.getByText("Требует обновления")).toBeTruthy();
  expect(seen).toContain("ru");
  await user.click(screen.getByRole("button", { name: row.name }));
  const d = within(await screen.findByRole("dialog"));
  expect(d.getByText(/Регион: Западный регион/)).toBeTruthy();
});
