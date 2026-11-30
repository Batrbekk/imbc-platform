// Каталог OP-02: действия шапки и диалог «Выгрузить производителей» (OPR-05, OPR-14, OPR-15, GEN-08).
import { CATALOG_DOWNLOAD_CONTEXT_HEADER } from "@imbc/contracts";
import { focusManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { meKey, type Me } from "@/lib/session";
import { dismissAllToasts } from "@/portal/ui/toast-store";

import en from "../messages/en.json";
import { problem, stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const person = "00000000-0000-4000-8000-000000000001";
const org = "00000000-0000-4000-8000-000000000002";
const other = "00000000-0000-4000-8000-000000000011";
const exportApi = "/api/v1/catalog/exports";
const previewApi = `${exportApi}/preview`;
const portal = en.portal.catalogue;
const dialogText = portal.exportDialog;
const csv = "text/csv; charset=utf-8";
const xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
let saved: string[];

function me(role: Me["user"]["role"], organizationType?: Me["user"]["organizationType"]): Me {
  return {
    user: {
      id: person,
      email: "user@imbc.local",
      fullName: null,
      role,
      organizationId: org,
      organizationType: organizationType ?? (role === "operator" || role === "observer" ? role : "imbc"),
      locale: "en",
    },
    gates: { mfa: true, responsibility: true },
    homePath: "/dashboard",
  };
}
const previewBody = (rowCount = 3) => ({
  body: {
    contractVersion: 2,
    rowCount,
    profileCount: 2,
    snapshotTime: "2026-11-18T10:00:00.000Z",
    selectionBasis: "visible_verified_products",
  },
});
const emptySearch = { body: { items: [], total: 0, page: 1, pageSize: 25 } };
const file = (name: string, media: string) =>
  new Response(new Uint8Array([1, 2, 3]), {
    headers: { "content-type": media, "content-disposition": `attachment; filename="${name}"` },
  });
const posts = (api: ReturnType<typeof stubApi>, path: string) =>
  api.mock.calls.filter(([url, init]) => url === path && init?.method === "POST");

beforeEach(() => {
  saved = [];
  vi.stubGlobal(
    "URL",
    class TestUrl extends URL {
      static createObjectURL = vi.fn(() => "blob:local-test");
      static revokeObjectURL = vi.fn();
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    if (this.protocol === "blob:") saved.push(this.download);
  });
});
afterEach(() => {
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
  dismissAllToasts();
});

async function openDialog(user: ReturnType<typeof renderRoute>["user"]) {
  const button = await screen.findByRole("button", { name: portal.export });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  await user.click(button);
  return screen.findByRole("dialog", { name: dialogText.title });
}

describe("диалог выгрузки производителей (OPR-14)", () => {
  it("диалог показывает счётчики предпросмотра и выбранный XLSX", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/catalog/search": emptySearch,
      [`POST ${previewApi}`]: previewBody(),
    });
    const { user } = renderRoute("/catalog", { locale: "en" });
    const dialog = await openDialog(user);

    // Блок счётчиков: «Компании 2» и «Строки файла 3» (profileCount и rowCount ответа).
    const counters = [...dialog.querySelectorAll("strong.tabular-nums")].map((node) => node.parentElement?.textContent);
    expect(counters).toEqual([`${dialogText.companies} 2`, `${dialogText.rows} 3`]);
    const radios = within(dialog).getAllByRole("radio");
    expect(radios.map((radio) => radio.parentElement?.textContent)).toEqual(["XLSX", "CSV"]);
    expect(within(dialog).getByRole("radio", { name: "XLSX" })).toHaveProperty("checked", true);
    expect(within(dialog).getByRole("radio", { name: "CSV" })).toHaveProperty("checked", false);
    // Разметка по operator.js:2213-2219.
    const form = dialog.querySelector<HTMLFormElement>("form#final-catalogue-export")!;
    expect(form).toBeTruthy();
    expect(form.querySelector("span#export-format-label")?.textContent).toBe(dialogText.format);
    const group = form.querySelector('div[role="radiogroup"].subscription-radio-group')!;
    expect(group.getAttribute("aria-labelledby")).toBe("export-format-label");
    expect(group.querySelectorAll("label.subscription-radio > input[type=radio][name=format] + span")).toHaveLength(2);
    expect(form.querySelector('p#catalogue-export-error[role="alert"]')?.textContent).toBe("");
    expect(within(dialog).getByText(dialogText.hint)).toBeTruthy();
    const save = dialog.querySelector<HTMLButtonElement>("button#catalogue-export-save")!;
    expect(save.type).toBe("submit");
    expect(save.getAttribute("form")).toBe("final-catalogue-export");
    expect(save.textContent).toBe(dialogText.submit);
    expect(dialog.querySelector('footer [data-fa="panel-close"]')?.textContent).toBe(en.portal.ui.cancel);
    // Кнопка шапки: основная, со значком, скрыта на телефоне.
    const trigger = screen.getByRole("button", { name: portal.export, hidden: true });
    expect(trigger.hasAttribute("data-mobile-desktop-only")).toBe(true);
    expect(trigger.getAttribute("data-fa")).toBe("catalogue-export");
    expect(trigger.classList.contains("button--primary")).toBe(true);
    expect(trigger.querySelector("i.ph-download-simple")).toBeTruthy();
  });

  it("«Отмена» закрывает диалог без формирования файла", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/catalog/search": emptySearch,
      [`POST ${previewApi}`]: previewBody(),
    });
    const { user } = renderRoute("/catalog", { locale: "en" });
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: en.portal.ui.cancel }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(api, exportApi)).toHaveLength(0);
    expect(saved).toEqual([]);
  });

  it("нет продукции — тост вместо диалога", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/catalog/search": emptySearch,
      [`POST ${previewApi}`]: previewBody(0),
    });
    const { user } = renderRoute("/catalog", { locale: "en" });
    const button = await screen.findByRole("button", { name: portal.export });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    await user.click(button);

    expect(await screen.findByText(dialogText.empty)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts(api, previewApi)).toHaveLength(1);
    expect(posts(api, exportApi)).toHaveLength(0);
  });

  it.each(["filters", "actor"] as const)(
    "диалог выгрузки закрывается и ничего не сохраняет после смены %s (Review Focus 3)",
    async (changed) => {
      const api = stubApi({
        "GET /api/auth/me": { body: me("operator") },
        "GET /api/v1/catalog/search": emptySearch,
        [`POST ${previewApi}`]: previewBody(),
        [`POST ${exportApi}`]: () => file("manufacturers-2026-11-18.xlsx", xlsx),
      });
      const { user, queryClient } = renderRoute("/catalog?q=steel", { locale: "en" });
      await openDialog(user);

      if (changed === "filters") {
        await user.type(screen.getByPlaceholderText(portal.search), " plate");
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      } else {
        const next = me("operator");
        next.user.id = other;
        await act(async () => {
          queryClient.setQueryData(meKey, next);
        });
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      }
      // Диалог не возвращается с прежними счётчиками, когда страница снова готова.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(saved).toEqual([]);
      expect(posts(api, exportApi)).toHaveLength(0);
    },
  );

  it("сбой формирования — сообщение в диалоге и повтор", async () => {
    let attempts = 0;
    const api = stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/catalog/search": emptySearch,
      [`POST ${previewApi}`]: previewBody(),
      [`POST ${exportApi}`]: () => {
        attempts++;
        return attempts === 1 ? Response.json({ code: "internal" }, { status: 500 }) : file("manufacturers-2026-11-18.csv", csv);
      },
    });
    const { user } = renderRoute("/catalog", { locale: "en" });
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("radio", { name: "CSV" }));
    await user.click(within(dialog).getByRole("button", { name: dialogText.submit }));

    await waitFor(() => expect(dialog.querySelector("#catalogue-export-error")?.textContent).toBe(dialogText.failed));
    // Диалог открыт, формат сохранён, кнопка снова доступна.
    expect(screen.getByRole("dialog", { name: dialogText.title })).toBe(dialog);
    expect(within(dialog).getByRole("radio", { name: "CSV" })).toHaveProperty("checked", true);
    const save = within(dialog).getByRole("button", { name: dialogText.submit });
    expect(save.hasAttribute("disabled")).toBe(false);
    expect(dialog.querySelector("form")?.hasAttribute("aria-busy")).toBe(false);
    expect(saved).toEqual([]);

    await user.click(save);
    await waitFor(() => expect(saved).toEqual(["manufacturers-2026-11-18.csv"]));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts(api, exportApi)).toHaveLength(2);
  });

  it("на время формирования кнопка занята, а закрыть окно нельзя", async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/catalog/search": emptySearch,
      [`POST ${previewApi}`]: previewBody(),
      [`POST ${exportApi}`]: () => pending,
    });
    const { user } = renderRoute("/catalog", { locale: "en" });
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: dialogText.submit }));

    const busy = await within(dialog).findByRole("button", { name: dialogText.submitting });
    expect(busy.hasAttribute("disabled")).toBe(true);
    expect(dialog.querySelector("form")?.getAttribute("aria-busy")).toBe("true");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: dialogText.title })).toBe(dialog);

    await act(async () => {
      finish(file("manufacturers-2026-11-18.xlsx", xlsx));
      await pending;
    });
    await waitFor(() => expect(saved).toEqual(["manufacturers-2026-11-18.xlsx"]));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("предпросмотр выгрузки (OPR-14, GEN-08)", () => {
  it("предпросмотр несёт контекст каталога и фильтры адреса", async () => {
    const calls: { headers: Headers; body: unknown }[] = [];
    stubApi({
      "GET /api/auth/me": { body: me("expert") },
      "GET /api/v1/catalog/search": emptySearch,
      [`POST ${previewApi}`]: (_url, init) => {
        calls.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
        return Response.json(previewBody().body);
      },
    });
    const { user } = renderRoute("/catalog?q=steel&region=KZ-ATY&surveyed=true", { locale: "en" });
    await openDialog(user);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.get(CATALOG_DOWNLOAD_CONTEXT_HEADER)).toBe(`${person}:${org}:expert:imbc`);
    expect(calls[0]!.headers.get("content-type")).toBe("application/json");
    // Тело — сами фильтры, без обёртки: так их читает сервер.
    expect(calls[0]!.body).toMatchObject({ q: "steel", region: ["KZ-ATY"], surveyed: true });
    expect(calls[0]!.body).not.toHaveProperty("filters");
  });

  it("409 catalog_context_changed закрывает доступ, как поиск; после восстановления сеанса окно само не открывается", async () => {
    let stale = false;
    let recover!: () => void;
    const recovered = new Promise<void>((resolve) => {
      recover = resolve;
    });
    const api = stubApi({
      "GET /api/auth/me": async () => {
        if (stale) await recovered;
        return Response.json(me("operator"));
      },
      "GET /api/v1/catalog/search": emptySearch,
      [`POST ${previewApi}`]: () => {
        stale = true;
        return Response.json({ code: "catalog_context_changed" }, { status: 409 });
      },
    });
    const { user, queryClient } = renderRoute("/catalog", { locale: "en" });
    const button = await screen.findByRole("button", { name: portal.export });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    await user.click(button);

    await waitFor(() => expect(queryClient.getQueryState(meKey)?.fetchStatus).toBe("fetching"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: portal.export })).toBeNull();
    expect(screen.queryByRole("button", { name: portal.subscribe })).toBeNull();
    // Тот же пользователь подтверждён заново: страница возвращается, окно — нет, предпросмотр не повторяется.
    await act(async () => recover());
    await screen.findByRole("button", { name: portal.export });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts(api, previewApi)).toHaveLength(1);
    expect(posts(api, exportApi)).toHaveLength(0);
    expect(saved).toEqual([]);
  });

  it("отказ предпросмотра 403 — сообщение под кнопкой, кнопка недоступна", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: me("expert") },
      "GET /api/v1/catalog/search": emptySearch,
      [`POST ${previewApi}`]: problem(403, "forbidden"),
    });
    const { user } = renderRoute("/catalog", { locale: "en" });
    const button = await screen.findByRole("button", { name: portal.export });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    await user.click(button);

    expect((await screen.findByRole("alert")).textContent).toContain(en.catalogDownload.notAvailable);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(posts(api, exportApi)).toHaveLength(0);
  });
});

describe("кнопки шапки по ролям (GEN-08)", () => {
  // Права проверяет сервер; интерфейс только прячет недоступное.
  // Директор и наблюдатель — как в прототипе: действий в шапке нет (`canExport`/`canSubscribe` = false, `rbac.js`).
  it.each([
    ["operator", "operator", true, true, true],
    ["expert", "imbc", true, false, true],
    ["director", "imbc", false, false, false],
    ["observer", "observer", false, false, false],
  ] as const)("%s (%s): «Выгрузить» %s, «Создать подписку» %s, «Скопировать ссылку» %s", async (role, type, exporting, subscribing, linking) => {
    stubApi({ "GET /api/auth/me": { body: me(role, type) }, "GET /api/v1/catalog/search": emptySearch });
    renderRoute("/catalog", { locale: "en" });

    await screen.findByText(portal.emptyTitle);
    const copy = screen.queryByRole("button", { name: portal.copyLink });
    expect(copy !== null).toBe(linking);
    // Ссылка копируется кнопкой набора; на телефоне её прячет `data-mobile-desktop-only`, как все кнопки шапки прототипа.
    if (copy) {
      expect(copy.classList.contains("button")).toBe(true);
      expect(copy.hasAttribute("data-mobile-desktop-only")).toBe(true);
    }
    expect(screen.queryByRole("button", { name: portal.export }) !== null).toBe(exporting);
    expect(screen.queryByRole("button", { name: portal.subscribe }) !== null).toBe(subscribing);
    // Ссылки «Подписки» в шапке нет ни у кого: переход — в меню Оператора.
    expect(screen.queryByRole("link", { name: en.exportSubscriptions.title })).toBeNull();
  });

  it("оператор организации-наблюдателя: страница закрыта, кнопок нет", async () => {
    const api = stubApi({ "GET /api/auth/me": { body: me("operator", "observer") }, "GET /api/v1/catalog/search": emptySearch });
    renderRoute("/catalog", { locale: "en" });

    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: portal.export })).toBeNull();
    expect(screen.queryByRole("button", { name: portal.subscribe })).toBeNull();
    expect(screen.queryByRole("button", { name: portal.copyLink })).toBeNull();
    expect(posts(api, previewApi)).toHaveLength(0);
  });

  it("порядок действий шапки: ссылка, подписка, выгрузка", async () => {
    stubApi({ "GET /api/auth/me": { body: me("operator") }, "GET /api/v1/catalog/search": emptySearch });
    renderRoute("/catalog", { locale: "en" });

    await screen.findByRole("button", { name: portal.export });
    const actions = document.querySelector('section[data-screen="OP-02"] .page-header')!;
    const names = [...actions.querySelectorAll("button")].map((button) => button.textContent);
    expect(names).toEqual([portal.copyLink, portal.subscribe, portal.export]);
    const subscribe = screen.getByRole("button", { name: portal.subscribe });
    expect(subscribe.getAttribute("data-fa")).toBe("catalogue-subscribe");
    expect(subscribe.hasAttribute("data-mobile-desktop-only")).toBe(true);
    expect(subscribe.querySelector("i.ph-calendar-blank")).toBeTruthy();
    expect(subscribe.classList.contains("button--secondary")).toBe(true);
  });
});

// Возврат в окно браузера: Me перепроверяется (чувствительный вид), доказательство сеанса меняется (GEN-08, OPR-14).
const refocus = () =>
  act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
const counts = (dialog: HTMLElement) => [...dialog.querySelectorAll("strong.tabular-nums")].map((node) => node.textContent);

describe("окно выгрузки и повторное подтверждение сеанса (OPR-14, GEN-08)", () => {
  function reverifiable(next: () => Response, second?: () => Response, exportReply?: (call: number) => Response | Promise<Response>) {
    let reverify = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previews: { headers: Headers; target: string }[] = [];
    let exports = 0;
    const slow = { search: 0 };
    const api = stubApi({
      "GET /api/auth/me": async () => {
        if (!reverify) return Response.json(me("operator"));
        await gate;
        return next();
      },
      "GET /api/v1/catalog/search": async () => {
        if (slow.search) await new Promise((resolve) => setTimeout(resolve, slow.search));
        return Response.json(emptySearch.body);
      },
      [`POST ${previewApi}`]: (url, init) => {
        previews.push({ headers: new Headers(init?.headers), target: String(init?.body) });
        if (previews.length > 1 && second) return second();
        const again = previews.length > 1;
        return Response.json({ ...previewBody().body, rowCount: again ? 7 : 3, profileCount: again ? 5 : 2 });
      },
      [`POST ${exportApi}`]: () => {
        exports++;
        return exportReply ? exportReply(exports) : file("manufacturers-2026-11-18.xlsx", xlsx);
      },
    });
    return { api, previews, slow, start: () => { reverify = true; }, release: () => act(async () => release()) };
  }

  it("переподтверждение того же пользователя: окно открыто, счётчики прочитаны заново, файл сохранён один раз", async () => {
    const ctl = reverifiable(() => Response.json(me("operator")));
    const { user } = renderRoute("/catalog", { locale: "en" });
    const dialog = await openDialog(user);
    expect(counts(dialog)).toEqual(["2", "3"]);

    ctl.start();
    await refocus();
    // Сеанс проверяется: окно на месте, кнопка недоступна, прежние счётчики не показаны как действующие.
    await waitFor(() => expect(screen.queryByRole("button", { name: portal.export })).toBeNull());
    expect(screen.getByRole("dialog", { name: dialogText.title })).toBe(dialog);
    expect(within(dialog).getByRole("button", { name: dialogText.submit }).hasAttribute("disabled")).toBe(true);
    expect(counts(dialog)).toEqual(["", ""]);
    expect(dialog.querySelector("[aria-busy=true]")).toBeTruthy();

    await ctl.release();
    await waitFor(() => expect(counts(dialog)).toEqual(["5", "7"]));
    expect(ctl.previews).toHaveLength(2);
    for (const call of ctl.previews)
      expect(call.headers.get(CATALOG_DOWNLOAD_CONTEXT_HEADER)).toBe(`${person}:${org}:operator:operator`);
    const submit = within(dialog).getByRole("button", { name: dialogText.submit });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
    await user.click(submit);
    await waitFor(() => expect(saved).toEqual(["manufacturers-2026-11-18.xlsx"]));
    expect(posts(ctl.api, exportApi)).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("отказ 409 при повторном предпросмотре закрывает окно; после восстановления сеанса третьего предпросмотра нет", async () => {
    const ctl = reverifiable(() => Response.json(me("operator")), () => Response.json({ code: "catalog_context_changed" }, { status: 409 }));
    const { user } = renderRoute("/catalog", { locale: "en" });
    await openDialog(user);

    ctl.start();
    await refocus();
    await ctl.release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await screen.findByRole("button", { name: portal.export });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(ctl.previews).toHaveLength(2);
    expect(saved).toEqual([]);
    expect(posts(ctl.api, exportApi)).toHaveLength(0);
  });

  it("отказ 409 при чтении поиска закрывает открытое окно", async () => {
    let refuse = false;
    const api = stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/catalog/search": () => {
        if (!refuse) return Response.json(emptySearch.body);
        refuse = false;
        return Response.json({ code: "catalog_context_changed" }, { status: 409 });
      },
      [`POST ${previewApi}`]: previewBody(),
    });
    const { user, queryClient } = renderRoute("/catalog", { locale: "en" });
    await openDialog(user);
    refuse = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["catalog"] });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts(api, previewApi)).toHaveLength(1);
    expect(saved).toEqual([]);
  });

  it("формирование прервано повторным подтверждением: сообщение в окне, после нового предпросмотра файл сохранён один раз", async () => {
    let finish!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const ctl = reverifiable(() => Response.json(me("operator")), undefined, (call) =>
      call === 1 ? first : file("manufacturers-2026-11-18.xlsx", xlsx));
    const { user } = renderRoute("/catalog", { locale: "en" });
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: dialogText.submit }));
    await within(dialog).findByRole("button", { name: dialogText.submitting });

    ctl.start();
    await refocus();
    await act(async () => {
      finish(file("manufacturers-2026-11-18.xlsx", xlsx));
      await first;
    });
    await waitFor(() => expect(dialog.querySelector("#catalogue-export-error")?.textContent).toBe(dialogText.failed));
    expect(saved).toEqual([]);
    expect(screen.getByRole("dialog", { name: dialogText.title })).toBe(dialog);

    await ctl.release();
    const submit = within(dialog).getByRole("button", { name: dialogText.submit });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
    expect(counts(dialog)).toEqual(["5", "7"]);
    await user.click(submit);
    await waitFor(() => expect(saved).toEqual(["manufacturers-2026-11-18.xlsx"]));
    expect(posts(ctl.api, exportApi)).toHaveLength(2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("результаты перечитаны при том же сеансе: предпросмотр запрашивается заново", async () => {
    const ctl = reverifiable(() => Response.json(me("operator")));
    const { user, queryClient } = renderRoute("/catalog", { locale: "en" });
    const dialog = await openDialog(user);
    expect(counts(dialog)).toEqual(["2", "3"]);

    ctl.slow.search = 60;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["catalog"] });
    });
    await waitFor(() => expect(counts(dialog)).toEqual(["5", "7"]));
    expect(ctl.previews).toHaveLength(2);
    expect(screen.getByRole("dialog", { name: dialogText.title })).toBe(dialog);
  });

  it("переподтверждение в другого пользователя: окно закрыто, ничего не сохранено и не запрошено", async () => {
    const stranger = me("operator");
    stranger.user.id = other;
    const ctl = reverifiable(() => Response.json(stranger));
    const { user } = renderRoute("/catalog", { locale: "en" });
    await openDialog(user);

    ctl.start();
    await refocus();
    await ctl.release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(ctl.previews).toHaveLength(1);
    expect(posts(ctl.api, exportApi)).toHaveLength(0);
    expect(saved).toEqual([]);
  });

  it("фильтры сменились во время подтверждения: окно закрыто, предпросмотра по старым нет", async () => {
    const ctl = reverifiable(() => Response.json(me("operator")));
    const { user, router } = renderRoute("/catalog?q=steel", { locale: "en" });
    await openDialog(user);

    ctl.start();
    await refocus();
    await act(() => router.navigate("/catalog?q=plate"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await ctl.release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(ctl.previews).toHaveLength(1);
    expect(saved).toEqual([]);
  });

  it("после закрытия окна (Escape) фокус на кнопке «Выгрузить»", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/catalog/search": emptySearch,
      [`POST ${previewApi}`]: previewBody(),
    });
    const { user } = renderRoute("/catalog", { locale: "en" });
    await openDialog(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: portal.export })));
  });

  it("две отправки в одном такте — один запрос файла; окно закрывается один раз, по сохранению", async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const api = stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/catalog/search": emptySearch,
      [`POST ${previewApi}`]: previewBody(),
      [`POST ${exportApi}`]: () => pending,
    });
    const { user } = renderRoute("/catalog", { locale: "en" });
    const dialog = await openDialog(user);
    const form = dialog.querySelector("form")!;
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    await within(dialog).findByRole("button", { name: dialogText.submitting });
    expect(screen.getByRole("dialog", { name: dialogText.title })).toBe(dialog);
    expect(posts(api, exportApi)).toHaveLength(1);

    await act(async () => {
      finish(file("manufacturers-2026-11-18.xlsx", xlsx));
      await pending;
    });
    await waitFor(() => expect(saved).toEqual(["manufacturers-2026-11-18.xlsx"]));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["filters", "actor"] as const)("поздний ответ предпросмотра после смены %s: окна и счётчиков нет", async (changed) => {
    let answer!: (response: Response) => void;
    const late = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const api = stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/catalog/search": emptySearch,
      [`POST ${previewApi}`]: () => late,
      [`POST ${exportApi}`]: () => file("manufacturers-2026-11-18.xlsx", xlsx),
    });
    const { user, router, queryClient } = renderRoute("/catalog?q=steel", { locale: "en" });
    const button = await screen.findByRole("button", { name: portal.export });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    await user.click(button);
    await waitFor(() => expect(posts(api, previewApi)).toHaveLength(1));

    if (changed === "filters") await act(() => router.navigate("/catalog?q=plate"));
    else {
      const next = me("operator");
      next.user.id = other;
      await act(async () => {
        queryClient.setQueryData(meKey, next);
      });
    }
    await act(async () => {
      answer(Response.json(previewBody().body));
      await late;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(dialogText.companies)).toBeNull();
    expect(posts(api, exportApi)).toHaveLength(0);
    expect(saved).toEqual([]);
  });
});
