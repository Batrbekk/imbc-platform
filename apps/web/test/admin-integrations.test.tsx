// Решение владельца 30.11.2026 (delta v1.4, IMBC-07, EXT-02): синхронизация Adata и e-Ondiris у администратора.
// Вкладка «Справочники и интеграции» показывает последний и следующий квартальный прогон и кнопку запуска Adata;
// шторка компании запускает синхронизацию одной компании и показывает итог и ошибку. Данные синтетические.
import type { AdminAdataBulkSyncPreview, AdminCompanySync, AdminIntegrations } from "@imbc/contracts";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CompanySyncPanel } from "@/features/admin-portal/company-sync";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { type ApiReply, problem, stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute } from "./support/render";

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const admin = { id: id(1), email: "admin@imbc.local", fullName: "Synthetic Admin", role: "administrator", organizationId: id(2), organizationType: "imbc", locale: "en" };
const me = { body: { user: admin, gates: { mfa: true, responsibility: true }, homePath: "/admin/overview", otpDelivery: "email" } };
const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

const integrations = (over: Partial<AdminIntegrations["quarterly"]> = {}): AdminIntegrations => ({
  asOf: "2026-11-30T10:00:00.000Z",
  integrations: [
    { provider: "adata", state: "accepted", observedAt: "2026-11-30T09:00:00.000Z" },
    { provider: "e_ondiris", state: "unobserved", observedAt: null },
  ],
  quarterly: {
    enabled: true,
    lastRun: { quarterStart: "2026-10-01", startedAt: "2026-09-30T19:15:00.000Z", completedAt: null, dispatched: 20, remaining: 5 },
    nextRunAt: "2026-12-31T19:00:00.000Z",
    ...over,
  },
  allowance: { periodStart: "2026-11-04", used: 20, limit: 25 },
});

describe("вкладка интеграций администратора", () => {
  it("последний и следующий квартальный прогон, квота Adata; только у Adata есть кнопка массового запуска", async () => {
    stubApi({
      "GET /api/auth/me": me,
      "GET /api/v1/admin/portal/operators": { body: { items: [] } },
      "GET /api/v1/org-chart-sample": { body: { current: null } },
      "GET /api/v1/admin/portal/integrations/adata/sync": {body:{
        eligible: 6,willQueue:5,remaining:5,limit:25,used:20,confirmation:"1800000000000."+"a".repeat(64),
      }},
      "GET /api/v1/admin/portal/integrations": { body: integrations() },
    });
    renderRoute("/admin/system?tab=references", { locale: "en" });
    const t = en.adminIntegrations;
    expect(await screen.findByRole("tab", { name: en.adminSystem.tab.references })).toBeTruthy();
    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-admin-integrations][data-quarterly]");
      expect(el).not.toBeNull();
      return el!;
    });
    expect(card.dataset.quarterly).toBe("on");
    const scope = within(card);
    expect(scope.getByText(t.quarterly)).toBeTruthy();
    expect(scope.getByText(t.enabled)).toBeTruthy();
    // Almaty time (UTC+5): started 01.10.2026 00:15, next run 01.01.2027 00:00.
    expect(card.querySelector("[data-last-run]")?.textContent).toContain("10/1/26, 12:15 AM");
    expect(card.querySelector("[data-last-run]")?.textContent).toContain("5");
    expect(card.querySelector("[data-next-run]")?.textContent).toContain("1/1/27, 12:00 AM");
    expect(card.querySelector("[data-adata-allowance]")?.textContent).toContain("25");
    expect(scope.getByText(t.manualHint)).toBeTruthy();
    // Owner decision 06.12.2026: one button of the prototype in the Adata line; without a preview it waits.
    expect(scope.getAllByRole("button").map((b) => b.textContent)).toEqual([t.bulk.run]);
  });

  it("выключенный прогон: следующий запуск не обещан", async () => {
    stubApi({
      "GET /api/auth/me": me,
      "GET /api/v1/admin/portal/operators": { body: { items: [] } },
      "GET /api/v1/org-chart-sample": { body: { current: null } },
      "GET /api/v1/admin/portal/integrations": { body: integrations({ enabled: false, lastRun: null }) },
    });
    renderRoute("/admin/system?tab=references", { locale: "ru" });
    const t = ru.adminIntegrations;
    expect(await screen.findByText(t.nextRunOff)).toBeTruthy();
    expect(screen.getByText(t.noRun)).toBeTruthy();
    expect(screen.getByText(t.disabled)).toBeTruthy();
  });
});

// Решение владельца 06.12.2026 (IMBC-07, EXT-02, GEN-08): «Запустить синхронизацию» Adata по всем компаниям — окно
// подтверждения прототипа (`confirm()`), 409 с новым числом, тост после запуска, недоступная кнопка без числа.
describe("запуск Adata по всем компаниям", () => {
  const BULK = "/api/v1/admin/portal/integrations/adata/sync";
  const preview = (over: Partial<AdminAdataBulkSyncPreview> = {}): AdminAdataBulkSyncPreview => ({
    eligible: 812, willQueue: 5, remaining: 5, limit: 25, used: 20, confirmation: "1800000000000." + "a".repeat(64), ...over,
  });
  const base = (extra: Record<string, ApiReply>) => ({
    "GET /api/auth/me": me,
    "GET /api/v1/notifications/badge": { body: { unread: 0 } },
    "GET /api/v1/admin/portal/operators": { body: { items: [] } },
    "GET /api/v1/org-chart-sample": { body: { current: null } },
    "GET /api/v1/admin/portal/integrations": { body: integrations() },
    ...extra,
  });
  const button = async (label: string) => {
    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-admin-integrations][data-quarterly]");
      expect(el).not.toBeNull();
      return el!;
    });
    const run = within(card).getByRole("button", { name: label }) as HTMLButtonElement;
    await waitFor(() => expect(run.disabled).toBe(false));
    return run;
  };
  const posts = (api: ReturnType<typeof stubApi>) => api.mock.calls.filter(([url, init]) => String(url).endsWith(BULK) && init?.method === "POST");

  it("окно: число компаний, остаток квоты после запуска, предупреждение; «Отмена» ничего не запускает", async () => {
    const api = stubApi(base({ [`GET ${BULK}`]: { body: preview({ eligible: 812, willQueue: 5 }) } }));
    const { user } = renderRoute("/admin/system?tab=references", { locale: "en" });
    const t = en.adminIntegrations.bulk;
    await user.click(await button(t.run));
    const dialog = within(await screen.findByRole("alertdialog", { name: t.run }));
    expect(dialog.getByText(t.warning)).toBeTruthy();
    expect(dialog.getByText(t.companies)).toBeTruthy();
    expect(document.querySelector("[data-bulk-companies]")?.textContent).toBe("5");
    expect(document.querySelector("[data-bulk-remaining]")?.textContent).toBe(fill(t.ofLimit, { left: "0", limit: "25" }));
    expect(dialog.getByText(fill(t.capped, { rest: "807" }))).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: t.cancel }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(posts(api)).toEqual([]);
  });

  it("«Запустить»: тело с числом и Idempotency-Key, тост, окно закрыто, числа перечитаны", async () => {
    let current = preview({ eligible: 3, willQueue: 3, remaining: 5 });
    const api = stubApi(base({
      [`GET ${BULK}`]: () => Response.json(current),
      [`POST ${BULK}`]: () => {
        current = preview({ eligible: 0, willQueue: 0, remaining: 2 });
        return Response.json({ queued: 3, remaining: 2, limit: 25, used: 20, replayed: false }, { status: 202 });
      },
    }));
    const { user } = renderRoute("/admin/system?tab=references", { locale: "en" });
    const t = en.adminIntegrations.bulk;
    await user.click(await button(t.run));
    const dialog = within(await screen.findByRole("alertdialog", { name: t.run }));
    expect(document.querySelector("[data-bulk-remaining]")?.textContent).toBe(fill(t.ofLimit, { left: "2", limit: "25" }));
    await user.click(dialog.getByRole("button", { name: t.confirm }));
    expect(await screen.findByText(fill(t.started, { total: "3" }))).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const [[, init]] = posts(api);
    expect(JSON.parse(String(init?.body))).toEqual({ expectedCount: 3, confirmation: preview().confirmation });
    expect((init?.headers as Record<string, string>)["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
    // Nothing left to queue: the button waits with the reason.
    expect(await screen.findByText(t.hint.noneEligible)).toBeTruthy();
    const run = screen.getByRole("button", { name: t.run }) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    expect(posts(api)).toHaveLength(1);
  });

  it("409: число изменилось — окно остаётся и показывает новое число; повтор — с новым ключом", async () => {
    let current = preview({ eligible: 4, willQueue: 4 });
    const api = stubApi(base({
      [`GET ${BULK}`]: () => Response.json(current),
      [`POST ${BULK}`]: (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { expectedCount: number };
        if (body.expectedCount === 4) {
          current = preview({ eligible: 2, willQueue: 2 });
          return Response.json({ type: "about:blank", title: "changed", status: 409, code: "adata_bulk_count_changed" }, { status: 409 });
        }
        return Response.json({ queued: 2, remaining: 3, limit: 25, used: 20, replayed: false }, { status: 202 });
      },
    }));
    const { user } = renderRoute("/admin/system?tab=references", { locale: "ru" });
    const t = ru.adminIntegrations.bulk;
    await user.click(await button(t.run));
    const dialog = within(await screen.findByRole("alertdialog", { name: t.run }));
    await waitFor(() => expect(document.querySelector("[data-bulk-companies]")?.textContent).toBe("4"));
    await user.click(dialog.getByRole("button", { name: t.confirm }));
    expect(await dialog.findByText(t.changed)).toBeTruthy();
    await waitFor(() => expect(document.querySelector("[data-bulk-companies]")?.textContent).toBe("2"));
    const confirm = dialog.getByRole("button", { name: t.confirm }) as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    await user.click(confirm);
    expect(await screen.findByText(fill(t.started, { total: "2" }))).toBeTruthy();
    const [first, second] = posts(api).map(([, init]) => (init?.headers as Record<string, string>)["Idempotency-Key"]);
    expect(first).not.toBe(second);
  });

  it.each([
    ["noneEligible", { eligible: 0, willQueue: 0, remaining: 5 }],
    ["quota", { eligible: 40, willQueue: 0, remaining: 0, used: 25 }],
  ] as const)("кнопка недоступна, причина названа (%s), в трёх языках", async (reason, over) => {
    for (const [locale, messages] of [["en", en], ["ru", ru], ["kk", kk]] as const) {
      stubApi(base({ [`GET ${BULK}`]: { body: preview(over) } }));
      renderRoute("/admin/system?tab=references", { locale });
      const hint = await screen.findByText(messages.adminIntegrations.bulk.hint[reason]);
      const run = screen.getByRole("button", { name: messages.adminIntegrations.bulk.run }) as HTMLButtonElement;
      expect(run.disabled).toBe(true);
      expect(run.getAttribute("aria-describedby")).toBe(hint.id);
      cleanup();
    }
  });

  it("на телефоне кнопки нет (desktopButton прототипа)", async () => {
    mockSmallScreen(true);
    stubApi(base({ [`GET ${BULK}`]: { body: preview() } }));
    renderRoute("/admin/system?tab=references", { locale: "en" });
    expect(await screen.findByText(en.adminIntegrations.quarterly)).toBeTruthy();
    expect(screen.queryByRole("button", { name: en.adminIntegrations.bulk.run })).toBeNull();
  });
});

describe("шторка синхронизации одной компании", () => {
  const profileId = id(50);
  const path = `/api/v1/admin/portal/manufacturers/${profileId}/sync`;
  const status = (over: Partial<AdminCompanySync> = {}): AdminCompanySync => ({
    profileId,
    running: false,
    adata: { state: "none", requestedAt: null, completedAt: null, failure: null },
    eOndiris: { state: "no_source", observedAt: null, lastAttemptAt: null },
    lastRequestedAt: null,
    ...over,
  });
  const render = () =>
    renderRoute("/", {
      locale: "en",
      routes: [{ path: "/", element: <CompanySyncPanel target={{ profileId, name: "Synthetic Works LLP" }} onClose={vi.fn()} /> }],
    });

  it("запуск ставит задание; пока оно идёт, кнопка недоступна; итог и ошибка Adata видны", async () => {
    let current = status();
    const api = stubApi({
      [`GET ${path}`]: () => Response.json(current),
      [`POST ${path}`]: () => {
        current = status({ running: true, adata: { state: "queued", requestedAt: "2026-11-30T10:00:00.000Z", completedAt: null, failure: null }, lastRequestedAt: "2026-11-30T10:00:00.000Z" });
        return Response.json(current, { status: 202 });
      },
    });
    const { user } = render();
    const t = en.adminCompanySync;
    const dialog = within(await screen.findByRole("dialog", { name: t.title }));
    expect(await dialog.findByText(t.adata.none)).toBeTruthy();
    expect(dialog.getByText(t.eOndiris.no_source)).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: t.start }));
    expect(await dialog.findByText(t.adata.queued)).toBeTruthy();
    const running = dialog.getByRole("button", { name: t.running }) as HTMLButtonElement;
    expect(running.disabled).toBe(true);
    await user.click(running);
    expect(api.mock.calls.filter(([url, init]) => String(url) === path && init?.method === "POST")).toHaveLength(1);

    // The worker's failure is shown once the status is read again.
    current = status({ adata: { state: "quota_exhausted", requestedAt: "2026-11-30T10:00:00.000Z", completedAt: "2026-11-30T10:01:00.000Z", failure: null } });
    await waitFor(() => expect(dialog.getByText(t.failureHint.quota_exhausted)).toBeTruthy(), { timeout: 8000 });
    expect(dialog.getByText(fill(t.completedAt, { at: "11/30/26, 3:01 PM" }))).toBeTruthy();
  }, 15000);

  it("отказ сервера переведён: запуск уже идёт", async () => {
    stubApi({ [`GET ${path}`]: { body: status() }, [`POST ${path}`]: problem(409, "sync_in_progress") });
    const { user } = render();
    const t = en.adminCompanySync;
    const dialog = within(await screen.findByRole("dialog", { name: t.title }));
    await user.click(await dialog.findByRole("button", { name: t.start }));
    expect(await dialog.findByText(t.errors.sync_in_progress)).toBeTruthy();
  });
});

describe("каталог администратора: пункт меню строки", () => {
  it("«Синхронизировать Adata и e-Ondiris» открывает шторку компании (companyMenuItems прототипа)", async () => {
    const profileId = id(212), name = "Synthetic Components", stamp = "2026-11-10T00:00:00.000Z";
    const row = { view: "internal", profileId, bin: "900000000212", nameEn: null, nameRu: name, region: "KZ-ATY", regions: ["KZ-ATY"], profileStatus: "verified", commodityGroups: ["A"], mainTnved: null, certificateTypes: [], siteSurveyed: false, tier: "tier_1", verifiedAt: stamp, updateStatus: "active", pendingChanges: false, worksWithCount: 0, published: true };
    stubApi({
      "GET /api/auth/me": me,
      "GET /api/v1/notifications/badge": { body: { unread: 0 } },
      "GET /api/v1/catalog/search": { body: { contractVersion: 2, view: "internal", items: [row], total: 1, page: 1, pageSize: 20 } },
      "GET /api/v1/admin/portal/manufacturers": { body: { items: [], total: 0, limit: 10, offset: 0 } },
      [`GET /api/v1/admin/portal/manufacturers/${profileId}/sync`]: {
        body: { profileId, running: false, adata: { state: "received", requestedAt: stamp, completedAt: stamp, failure: null }, eOndiris: { state: "no_source", observedAt: null, lastAttemptAt: null }, lastRequestedAt: stamp },
      },
    });
    const { user } = renderRoute("/admin/catalog", { locale: "en" });
    expect(await screen.findByRole("link", { name })).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: /Actions.*Synthetic Components|Synthetic Components.*actions/i }));
    const items = within(await screen.findByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent);
    expect(items).toEqual(expect.arrayContaining([en.adminRegistry.syncCompany, en.adminRegistry.archiveCompany]));
    await user.click(screen.getByRole("menuitem", { name: en.adminRegistry.syncCompany }));
    const dialog = within(await screen.findByRole("dialog", { name: en.adminCompanySync.title }));
    expect(dialog.getByText(name)).toBeTruthy();
    expect(await dialog.findByText(en.adminCompanySync.adata.received)).toBeTruthy();
  });
});
