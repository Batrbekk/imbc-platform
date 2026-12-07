// Кабинет администратора: организации и аккаунты (ADM-01, ADM-02, ADM-03, ADM-05, ADM-06, GEN-05, AUTH-06, AUTH-07).
import { ADMIN_PROBLEM_CODES, type AdminAccount, type AdminAccounts } from "@imbc/contracts";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";

import { ADMIN_PROBLEM_MESSAGES } from "@/routes/app/admin-actions";
import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { type ApiReply, problem, stubApi } from "./support/api";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
});

const ADMIN: Me = {
  user: {
    id: "00000000-0000-4000-8000-000000000001",
    email: "admin@imbc.local",
    fullName: "Администратор IMBC",
    role: "administrator",
    organizationId: "00000000-0000-4000-8000-000000000002",
    organizationType: "imbc",
    locale: "kk",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/admin/accounts",
  otpDelivery: "email",
};

const IMBC_ID = "00000000-0000-4000-8000-000000000002";
const OPERATOR_ID = "00000000-0000-4000-8000-000000000010";
const OBSERVER_ID = "00000000-0000-4000-8000-000000000020";
const EXPERT_ID = "00000000-0000-4000-8000-000000000003";
const OPERATOR_ACCOUNT_ID = "00000000-0000-4000-8000-000000000011";
const MAKER_ID = "00000000-0000-4000-8000-000000000041";

const ACCOUNTS: AdminAccounts = {
  imbcMailbox: null,
  organizations: [
    {
      id: IMBC_ID,
      name: "IMBC",
      type: "imbc",
      isMajorOperator: false,
      accounts: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          email: "admin@imbc.local",
          // Имя не совпадает с подписью роли «Администратор IMBC».
          fullName: "Демо Администратор",
          role: "administrator",
          state: "active",
          // 08:30 UTC — 13:30 в Алматы.
          lastSignInAt: "2026-11-12T08:30:00Z",
        },
        {
          id: EXPERT_ID,
          email: "expert@imbc.local",
          fullName: null,
          role: "expert",
          state: "invited",
          lastSignInAt: null,
        },
      ],
    },
    {
      id: OPERATOR_ID,
      name: "Оператор (демо)",
      type: "operator",
      isMajorOperator: true,
      accounts: [
        {
          id: OPERATOR_ACCOUNT_ID,
          email: "operator@operator.local",
          fullName: "Специалист оператора",
          role: "operator",
          state: "blocked",
          lastSignInAt: null,
        },
      ],
    },
    {
      id: OBSERVER_ID,
      name: "Наблюдатель (демо)",
      type: "observer",
      isMajorOperator: false,
      accounts: [
        {
          id: "00000000-0000-4000-8000-000000000021",
          email: "observer@observer.local",
          fullName: "Наблюдатель",
          role: "observer",
          state: "inactive",
          lastSignInAt: null,
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000030",
      name: "ТОО «Демо Агро Өнім»",
      type: "manufacturer",
      isMajorOperator: false,
      accounts: [],
    },
    {
      id: "00000000-0000-4000-8000-000000000040",
      name: "ТОО «Станок»",
      type: "manufacturer",
      isMajorOperator: false,
      accounts: [
        {
          id: MAKER_ID,
          email: "maker@maker.local",
          fullName: "Производитель",
          role: "manufacturer",
          state: "active",
          // 04:00 UTC — 09:00 в Алматы.
          lastSignInAt: "2026-11-10T04:00:00Z",
        },
      ],
    },
  ],
};

const ACCOUNTS_PATH = "/api/v1/admin/accounts";


const accountOf = (id: string): AdminAccount =>
  ACCOUNTS.organizations.flatMap((o) => o.accounts).find((a) => a.id === id)!;

/** Подменённый BFF администратора: /me, список и маршруты действий (по умолчанию — успех). */
function stubAdmin(handlers: Record<string, ApiReply> = {}, accounts: unknown = ACCOUNTS) {
  return stubApi({
    "GET /api/auth/me": { body: ADMIN },
    [`GET ${ACCOUNTS_PATH}`]: { body: accounts },
    ...handlers,
  });
}

const listCalls = (api: Mock<typeof fetch>) =>
  api.mock.calls.filter(([url, init]) => String(url) === ACCOUNTS_PATH && (init?.method ?? "GET") === "GET");

/** Тела запросов метода к пути, в порядке отправки. */
const sent = (api: Mock<typeof fetch>, method: string, path: string) =>
  api.mock.calls
    .filter(([url, init]) => String(url) === path && init?.method === method)
    .map(([, init]) => (init?.body ? JSON.parse(String(init.body)) : undefined));

/** Подстановка `{name}` в текст сообщения, как это делает use-intl. */
const fill = (text: string, values: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

type Messages = typeof en;

/** Кнопка меню действий строки. */
const menuButton = (m: Messages, email: string) =>
  screen.getByRole("button", { name: fill(m.portal.ui.rowActions.forRow, { name: email }) });

/** Открывает меню действий строки и возвращает подписи пунктов. */
async function openMenu(user: UserEvent, m: Messages, email: string) {
  await user.click(menuButton(m, email));
  const menu = await screen.findByRole("menu");
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

async function closeMenu(user: UserEvent) {
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

/** Выбор варианта в Select по имени поля. */
/** Выбор в портальном `Choice`: кнопка с подписью поля, список `listbox`. */
/** Выбор роли в шторке: радиокнопки группы с подписью поля. */
async function choose(user: UserEvent, field: string, option: string) {
  await user.click(within(within(screen.getByRole("dialog")).getByRole("group", { name: field })).getByRole("radio", { name: option }));
}

const options = async (_user: UserEvent, field: string) =>
  within(within(screen.getByRole("dialog")).getByRole("group", { name: field }))
    .getAllByRole("radio")
    .map((radio) => radio.closest("label")?.textContent?.trim());

describe("организации и аккаунты администратора (ADM-02)", () => {
  it("exposes a cabinet result only after a successful accounts response, including a verified empty list", async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { release = resolve; });
    const api = stubAdmin({ [`GET ${ACCOUNTS_PATH}`]: () => pending });
    renderRoute("/admin/accounts", { locale: "en" });
    await waitFor(() => expect(api.mock.calls.some(([url]) => String(url).includes(ACCOUNTS_PATH))).toBe(true));
    expect(document.querySelector('[data-cabinet-result="admin-accounts"]')).toBeNull();
    release(Response.json({ organizations: [], imbcMailbox: null }));
    await screen.findByText(en.adminAccounts.empty);
    expect(document.querySelector('[data-cabinet-result="admin-accounts"]')).not.toBeNull();
  });

  it("пусто и сбой различаются", async () => {
    stubAdmin({}, { organizations: [], imbcMailbox: null });
    renderRoute("/admin/accounts", { locale: "kk" });

    expect(await screen.findByText(kk.adminAccounts.empty)).toBeTruthy();
    expect(screen.queryByText(kk.adminAccounts.loadError)).toBeNull();
    cleanup();

    let fail = true;
    const unavailable = problem(503, "unavailable") as (url: URL) => Response;
    const api = stubAdmin({ [`GET ${ACCOUNTS_PATH}`]: (url) => (fail ? unavailable(url) : Response.json(ACCOUNTS)) });
    const { user } = renderRoute("/admin/accounts", { locale: "kk" });

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(kk.adminAccounts.loadError)).toBeTruthy();
    expect(screen.queryByText(kk.adminAccounts.empty)).toBeNull();
    // Без списка действовать не над чем: кнопок создания и приглашения нет.
    expect(screen.queryByRole("button", { name: kk.adminAccounts.inviteUser })).toBeNull();
    fail = false;
    await user.click(within(alert).getByRole("button", { name: kk.common.retry }));
    expect(await screen.findByText("Оператор (демо)")).toBeTruthy();
    expect(screen.queryByText(kk.adminAccounts.loadError)).toBeNull();
    expect(listCalls(api)).toHaveLength(2);
  });
});

describe("кабинет администратора: действия (ADM-01, ADM-02, ADM-03, ADM-05, GEN-05, AUTH-06)", () => {
  it("действия по состоянию: invited — повтор приглашения; active — блокировка через подтверждение; blocked — разблокировка; IMBC — смена роли; производитель — смена почты; своя строка — без блокировки и смены роли", async () => {
    const accountPath = (id: string, action: string) => `${ACCOUNTS_PATH}/${id}/${action}`;
    const api = stubAdmin({
      [`POST ${accountPath(EXPERT_ID, "invitation")}`]: { status: 202, body: { status: "password_email_queued" } },
      [`POST ${accountPath(MAKER_ID, "block")}`]: { body: { account: { ...accountOf(MAKER_ID), state: "blocked" } } },
      [`POST ${accountPath(OPERATOR_ACCOUNT_ID, "unblock")}`]: {
        body: { account: { ...accountOf(OPERATOR_ACCOUNT_ID), state: "inactive" } },
      },
    });
    const { user } = renderRoute("/admin/accounts", { locale: "en" });
    const t = en.adminAccounts;
    await screen.findByText("Оператор (демо)");

    // Своя строка — ни блокировки, ни смены роли; других действий у активного администратора нет.
    expect(screen.queryByRole("button", { name: fill(en.portal.ui.rowActions.forRow, { name: "admin@imbc.local" }) })).toBeNull();
    expect(await openMenu(user, en, "expert@imbc.local")).toEqual([t.resendInvitation, t.editUser, t.block]);
    await closeMenu(user);
    expect(await openMenu(user, en, "operator@operator.local")).toEqual([t.unblock]);
    await closeMenu(user);
    // Неактивный: повтора приглашения нет (вернётся через «Забыли пароль»), блокировать можно.
    expect(await openMenu(user, en, "observer@observer.local")).toEqual([t.block]);
    await closeMenu(user);
    // Активный: ссылка сброса пароля (решение владельца 30.11.2026); у приглашённого, заблокированного и неактивного её нет.
    expect(await openMenu(user, en, "maker@maker.local")).toEqual([t.editLoginEmail, t.sendPasswordReset, t.block]);
    await closeMenu(user);

    // Повтор приглашения — сразу, без подтверждения.
    await openMenu(user, en, "expert@imbc.local");
    await user.click(screen.getByRole("menuitem", { name: t.resendInvitation }));
    expect(await screen.findByText(t.invitationResent)).toBeTruthy();
    expect(sent(api, "POST", accountPath(EXPERT_ID, "invitation"))).toEqual([undefined]);
    await waitFor(() => expect(listCalls(api)).toHaveLength(2));

    // Блокировка — только после подтверждения; «Отмена» ничего не шлёт.
    await openMenu(user, en, "maker@maker.local");
    await user.click(screen.getByRole("menuitem", { name: t.block }));
    // Прототип `admin-confirmation`: заголовок — действие, под именем — последствие (ADM-02).
    let confirm = within(await screen.findByRole("alertdialog", { name: t.block }));
    expect(confirm.getByText(t.blockBody)).toBeTruthy();
    expect(confirm.getByText(t.blockConfirmText)).toBeTruthy();
    await user.click(confirm.getByRole("button", { name: t.cancel }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent(api, "POST", accountPath(MAKER_ID, "block"))).toEqual([]);

    await openMenu(user, en, "maker@maker.local");
    await user.click(screen.getByRole("menuitem", { name: t.block }));
    confirm = within(await screen.findByRole("alertdialog"));
    // Двойной щелчок — один запрос.
    await user.dblClick(confirm.getByRole("button", { name: t.block }));
    expect(await screen.findByText(fill(t.blocked, { email: "maker@maker.local" }))).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent(api, "POST", accountPath(MAKER_ID, "block"))).toHaveLength(1);

    // Разблокировка — через подтверждение прототипа; аккаунт, неактивный до блокировки, остаётся inactive — сказано, как вернуться.
    await openMenu(user, en, "operator@operator.local");
    await user.click(screen.getByRole("menuitem", { name: t.unblock }));
    confirm = within(await screen.findByRole("alertdialog", { name: t.unblock }));
    expect(confirm.getByText(t.unblockBody)).toBeTruthy();
    expect(sent(api, "POST", accountPath(OPERATOR_ACCOUNT_ID, "unblock"))).toEqual([]);
    await user.click(confirm.getByRole("button", { name: t.unblock }));
    expect(await screen.findByText(fill(t.unblockedInactive, { email: "operator@operator.local" }))).toBeTruthy();
    expect(sent(api, "POST", accountPath(OPERATOR_ACCOUNT_ID, "unblock"))).toEqual([undefined]);
    await waitFor(() => expect(listCalls(api)).toHaveLength(4));
  });

  it("ссылка сброса пароля: письмо уходит пользователю, администратор видит только итог; повтор чаще раза в минуту — понятная ошибка (AUTH-08)", async () => {
    const resetPath = `${ACCOUNTS_PATH}/${MAKER_ID}/password-reset`;
    let calls = 0;
    const api = stubAdmin({
      [`POST ${resetPath}`]: (url) =>
        ++calls === 1 ? Response.json({ account: accountOf(MAKER_ID) }, { status: 202 }) : (problem(429, "password_reset_too_soon") as (u: URL) => Response)(url),
    });
    const { user } = renderRoute("/admin/accounts", { locale: "ru" });
    const t = ru.adminAccounts;
    await screen.findByText("Оператор (демо)");
    await openMenu(user, ru, "maker@maker.local");
    await user.click(screen.getByRole("menuitem", { name: t.sendPasswordReset }));
    expect(await screen.findByText(fill(t.passwordResetSent, { email: "maker@maker.local" }))).toBeTruthy();
    expect(sent(api, "POST", resetPath)).toEqual([undefined]);
    // Ни ссылки, ни адреса Keycloak на странице нет.
    expect(document.body.textContent).not.toMatch(/https?:|\/kc\//u);
    await openMenu(user, ru, "maker@maker.local");
    await user.click(screen.getByRole("menuitem", { name: t.sendPasswordReset }));
    expect(await screen.findByText(t.errors.password_reset_too_soon)).toBeTruthy();
    expect(sent(api, "POST", resetPath)).toHaveLength(2);
  });

  it("смена роли и почты: последствие сказано до сохранения, тело запроса", async () => {
    const rolePath = `${ACCOUNTS_PATH}/${EXPERT_ID}/role`;
    const emailPath = `${ACCOUNTS_PATH}/${MAKER_ID}/email`;
    const api = stubAdmin({
      [`PUT ${rolePath}`]: { body: { account: { ...accountOf(EXPERT_ID), role: "director" } } },
      [`PUT ${emailPath}`]: { body: { account: { ...accountOf(MAKER_ID), email: "maker2@maker.local" } } },
    });
    const { user } = renderRoute("/admin/accounts", { locale: "ru" });
    const t = ru.adminAccounts;
    await screen.findByText("Оператор (демо)");

    await openMenu(user, ru, "expert@imbc.local");
    await user.click(screen.getByRole("menuitem", { name: t.editUser }));
    let dialog = within(
      await screen.findByRole("dialog", { name: fill(t.changeRoleTitle, { email: "expert@imbc.local" }) }),
    );
    expect(dialog.getByText(t.changeRoleHint)).toBeTruthy();
    // Роли сотрудника IMBC, текущая выбрана.
    expect((dialog.getByRole("radio", { name: ru.roles.expert }) as HTMLInputElement).checked).toBe(true);
    expect(await options(user, t.role)).toEqual([ru.roles.expert, ru.roles.administrator, ru.roles.director]);
    await choose(user, t.role, ru.roles.director);
    await user.click(dialog.getByRole("button", { name: t.save }));
    expect(await screen.findByText(fill(t.roleChanged, { email: "expert@imbc.local" }))).toBeTruthy();
    expect(sent(api, "PUT", rolePath)).toEqual([{ role: "director" }]);

    await openMenu(user, ru, "maker@maker.local");
    await user.click(screen.getByRole("menuitem", { name: t.editLoginEmail }));
    dialog = within(
      await screen.findByRole("dialog", { name: fill(t.changeEmailTitle, { email: "maker@maker.local" }) }),
    );
    expect(dialog.getByText(t.changeEmailHint)).toBeTruthy();
    // Письмо установки пароля — только у приглашённого.
    expect(dialog.queryByText(t.changeEmailInvitedHint)).toBeNull();
    await user.type(dialog.getByLabelText(t.newEmail), "maker2@maker");
    await user.click(dialog.getByRole("button", { name: t.save }));
    expect(await dialog.findByText(t.fieldErrors.email)).toBeTruthy();
    await user.type(dialog.getByLabelText(t.newEmail), ".local");
    await user.click(dialog.getByRole("button", { name: t.save }));
    expect(await screen.findByText(fill(t.emailChanged, { email: "maker2@maker.local" }))).toBeTruthy();
    expect(sent(api, "PUT", emailPath)).toEqual([{ email: "maker2@maker.local" }]);
    await waitFor(() => expect(listCalls(api)).toHaveLength(3));
  });

  it("ошибки self_action, identity_not_bound, not_invited переведены", async () => {
    const api = stubAdmin({
      [`POST ${ACCOUNTS_PATH}/${EXPERT_ID}/invitation`]: problem(409, "not_invited"),
      [`POST ${ACCOUNTS_PATH}/${MAKER_ID}/block`]: problem(409, "self_action"),
      [`PUT ${ACCOUNTS_PATH}/${MAKER_ID}/email`]: problem(409, "identity_not_bound"),
      [`POST ${ACCOUNTS_PATH}/${OPERATOR_ACCOUNT_ID}/unblock`]: problem(503, "busy"),
      [`PUT ${ACCOUNTS_PATH}/${EXPERT_ID}/role`]: problem(502, "http_502"),
    });
    const { user } = renderRoute("/admin/accounts", { locale: "ru" });
    const t = ru.adminAccounts;
    await screen.findByText("Оператор (демо)");

    await openMenu(user, ru, "expert@imbc.local");
    await user.click(screen.getByRole("menuitem", { name: t.resendInvitation }));
    expect(await screen.findByText(t.errors.not_invited)).toBeTruthy();

    await openMenu(user, ru, "maker@maker.local");
    await user.click(screen.getByRole("menuitem", { name: t.block }));
    const confirm = within(await screen.findByRole("alertdialog"));
    await user.click(confirm.getByRole("button", { name: t.block }));
    // Ошибка — в диалоге, он остаётся открытым.
    expect(await confirm.findByText(t.errors.self_action)).toBeTruthy();
    await user.click(confirm.getByRole("button", { name: t.cancel }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    await openMenu(user, ru, "maker@maker.local");
    await user.click(screen.getByRole("menuitem", { name: t.editLoginEmail }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText(t.newEmail), "maker2@maker.local");
    await user.click(dialog.getByRole("button", { name: t.save }));
    expect(await dialog.findByText(t.errors.identity_not_bound)).toBeTruthy();
    // Введённый адрес — правка: «Отмена» закрывает шторку без вопроса о потере правок.
    await user.click(dialog.getByRole("button", { name: t.cancel }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Запись занята — повтор безопасен; неизвестный код — общее сообщение.
    await openMenu(user, ru, "operator@operator.local");
    await user.click(screen.getByRole("menuitem", { name: t.unblock }));
    const unblockConfirm = within(await screen.findByRole("alertdialog"));
    await user.click(unblockConfirm.getByRole("button", { name: t.unblock }));
    expect(await unblockConfirm.findByText(t.errors.busy)).toBeTruthy();
    await user.click(unblockConfirm.getByRole("button", { name: t.cancel }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    await openMenu(user, ru, "expert@imbc.local");
    await user.click(screen.getByRole("menuitem", { name: t.editUser }));
    const role = within(await screen.findByRole("dialog"));
    await choose(user, t.role, ru.roles.director);
    await user.click(role.getByRole("button", { name: t.save }));
    expect(await role.findByText(t.errors.requestError)).toBeTruthy();
    // Список перечитан после трёх ответов 409 (он мог устареть), но не после 503 и 502.
    await waitFor(() => expect(listCalls(api)).toHaveLength(4));
  });

  it("сеанс закончился посреди действия: /me перечитан, итог можно скрыть", async () => {
    const api = stubAdmin({ [`POST ${ACCOUNTS_PATH}/${EXPERT_ID}/invitation`]: problem(401, "unauthenticated") });
    const { user } = renderRoute("/admin/accounts", { locale: "en" });
    const t = en.adminAccounts;
    await screen.findByText("Оператор (демо)");
    const meCalls = () => api.mock.calls.filter(([url]) => String(url) === "/api/auth/me").length;
    const before = meCalls();

    await openMenu(user, en, "expert@imbc.local");
    await user.click(screen.getByRole("menuitem", { name: t.resendInvitation }));
    expect(await screen.findByText(t.errors.session)).toBeTruthy();
    // AppShell по перечитанному /me уводит на вход (здесь /me ещё отвечает — страница остаётся).
    await waitFor(() => expect(meCalls()).toBeGreaterThan(before));

    await user.click(screen.getByRole("button", { name: t.dismiss }));
    expect(screen.queryByText(t.errors.session)).toBeNull();
  });

  it("каждый код ошибки маршрутов администратора переведён на три языка", () => {
    for (const code of ADMIN_PROBLEM_CODES) {
      const key = ADMIN_PROBLEM_MESSAGES[code];
      for (const [locale, messages] of Object.entries({ en, ru, kk }))
        expect(messages.adminAccounts.errors[key], `${locale}: ${code}`).toMatch(/\S/);
    }
  });

  it("на странице нет БИН и полей профиля (ADM-06)", async () => {
    // Ответ с лишними полями (новое поле API или ошибка сервера) читается, но лишнее не показывается.
    const leaky = {
      ...ACCOUNTS,
      organizations: ACCOUNTS.organizations.map((o) => ({
        ...o,
        bin: "123456789012",
        profileStatus: "verified",
        completeness: 87,
        accounts: o.accounts.map((a) => ({ ...a, idpSubject: "kc-subject-1" })),
      })),
    };
    const api = stubAdmin({}, leaky);
    const { user } = renderRoute("/admin/accounts", { locale: "ru" });
    await screen.findByText("ТОО «Станок»");

    // ADM-07 повторно проверяет /me при открытии чувствительной панели. Данные страницы по-прежнему
    // приходят единственным запросом списка организаций с ящиком IMBC;
    // запросов профилей, каталога и компаний нет ни при открытии, ни при открытии диалога приглашения.
    const requests = () => api.mock.calls.map(([url, init]) => `${init?.method ?? "GET"} ${String(url)}`);
    expect([...new Set(requests())].sort()).toEqual(["GET /api/auth/me", "GET /api/v1/notifications/feed?limit=12&offset=0&lang=ru", `GET ${ACCOUNTS_PATH}`].sort());
    expect(requests().filter(request => request !== "GET /api/auth/me").sort()).toEqual([`GET ${ACCOUNTS_PATH}`, "GET /api/v1/notifications/feed?limit=12&offset=0&lang=ru"].sort());

    const text = () => document.body.textContent ?? "";
    for (const forbidden of [
      "123456789012",
      "kc-subject-1",
      "87",
      ru.register.bin,
      ...Object.values(ru.profile.statusValue),
      ...Object.values(ru.catalog.tierValue),
    ])
      expect(text(), forbidden).not.toContain(forbidden);
    // И в диалоге приглашения — только почта, имя, организация и роль.
    await user.click(screen.getByRole("button", { name: ru.adminAccounts.inviteUser }));
    const dialog = await screen.findByRole("dialog");
    expect(requests().filter((request) => /profile|catalog|compan/i.test(request))).toEqual([]);
    expect(requests().filter(request => request !== "GET /api/auth/me").sort()).toEqual([`GET ${ACCOUNTS_PATH}`, "GET /api/v1/notifications/feed?limit=12&offset=0&lang=ru"].sort());
    expect(within(dialog).queryByText(ru.register.bin)).toBeNull();
    expect(
      within(dialog)
        .getAllByRole("textbox")
        .map((field) => field.id),
    ).toHaveLength(2);
    // Роль и организация — выбор портала (`Choice`): кнопки с подписью поля.
    expect(within(dialog).getByRole("button", { name: ru.adminAccounts.role })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: ru.adminAccounts.organization })).toBeTruthy();
    expect(within(dialog).getByLabelText(ru.portal.auth.loginEmail)).toBeTruthy();
    expect(within(dialog).getByLabelText(ru.portal.auth.fullName)).toBeTruthy();
  });

  it("меню и диалоги доступны с клавиатуры (Enter, Escape, возврат фокуса)", async () => {
    const emailPath = `${ACCOUNTS_PATH}/${MAKER_ID}/email`;
    const api = stubAdmin({
      [`PUT ${emailPath}`]: { body: { account: { ...accountOf(MAKER_ID), email: "maker2@maker.local" } } },
    });
    const { user } = renderRoute("/admin/accounts", { locale: "kk" });
    const t = kk.adminAccounts;
    await screen.findByText("Оператор (демо)");

    // Диалог с кнопки: Enter открывает, фокус внутри, Escape закрывает и возвращает фокус.
    const invite = screen.getByRole("button", { name: t.inviteUser });
    invite.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: t.inviteUser });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(invite));

    // Меню строки: Enter открывает, стрелки выбирают, Escape закрывает — фокус на кнопке меню.
    const menu = menuButton(kk, "maker@maker.local");
    menu.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(menu));

    // Подтверждение блокировки с клавиатуры: Escape закрывает без запроса, фокус — на кнопке меню.
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await waitFor(() => expect(document.activeElement?.textContent).toBe(t.editLoginEmail));
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(document.activeElement?.textContent).toBe(t.sendPasswordReset));
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(document.activeElement?.textContent).toBe(t.block));
    await user.keyboard("{Enter}");
    const confirm = await screen.findByRole("alertdialog");
    await waitFor(() => expect(confirm.contains(document.activeElement)).toBe(true));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(menu));
    expect(api.mock.calls.some(([url]) => String(url).endsWith("/block"))).toBe(false);

    // Смена почты: Enter в поле отправляет форму; после успеха фокус снова на кнопке меню.
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await waitFor(() => expect(document.activeElement?.textContent).toBe(t.editLoginEmail));
    await user.keyboard("{Enter}");
    const email = within(await screen.findByRole("dialog"));
    await waitFor(() => expect(document.activeElement).toBe(email.getByLabelText(t.newEmail)));
    await user.keyboard("maker2@maker.local{Enter}");
    expect(await screen.findByText(fill(t.emailChanged, { email: "maker2@maker.local" }))).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(menu));
    expect(sent(api, "PUT", emailPath)).toEqual([{ email: "maker2@maker.local" }]);
  });

  it("тексты на kk и en", async () => {
    for (const [locale, m] of [
      ["kk", kk],
      ["en", en],
    ] as const) {
      stubAdmin();
      const { user } = renderRoute("/admin/accounts", { locale });
      const t = m.adminAccounts;
      await screen.findByText("Оператор (демо)");

      expect(screen.getByRole("button", { name: t.inviteUser }), locale).toBeTruthy();
      expect(await openMenu(user, m, "expert@imbc.local"), locale).toEqual([t.resendInvitation, t.editUser, t.block]);
      await user.click(screen.getByRole("menuitem", { name: t.block }));
      const confirm = within(await screen.findByRole("alertdialog"));
      expect(confirm.getByRole("heading", { name: t.block }), locale).toBeTruthy();
      expect(confirm.getByText(t.blockBody), locale).toBeTruthy();
      expect(confirm.getByText(t.blockConfirmText), locale).toBeTruthy();
      expect(confirm.getByRole("button", { name: t.cancel }), locale).toBeTruthy();
      cleanup();
    }
  });
});

describe("кабинет администратора: разделы и состояния (ADM-02, ADM-06, AUTH-07)", () => {
  it("подписи из брифа: «Электронная почта», «Имя и фамилия», «Ещё не входил» и последствие блокировки — на трёх языках", () => {
    expect([kk, ru, en].map((m) => m.adminAccounts.email)).toEqual(["Электрондық пошта", "Электронная почта", "Email"]);
    expect([kk, ru, en].map((m) => m.adminAccounts.name)).toEqual(["Аты-жөні", "Имя и фамилия", "Full name"]);
    expect([kk, ru, en].map((m) => m.adminAccounts.stateHint.invited)).toEqual([
      "Әлі кірмеген",
      "Ещё не входил",
      "Not signed in yet",
    ]);
    // Блокировка снимает доверие к устройствам: после разблокировки нужен код из письма.
    expect(ru.adminAccounts.blockConfirmText).toContain("доверие к устройствам");
    expect(ru.adminAccounts.blockConfirmText).toContain("код из письма");
    expect(en.adminAccounts.blockConfirmText).toContain("trust in its devices");
    expect(en.adminAccounts.blockConfirmText).toContain("emailed code");
    expect(kk.adminAccounts.blockConfirmText).toContain("құрылғыларға");
    expect(kk.adminAccounts.blockConfirmText).toContain("код");
  });

  it("разблокировка не входившего: итог просит отправить приглашение снова, как у неактивного — путь возврата", async () => {
    stubAdmin({
      [`POST ${ACCOUNTS_PATH}/${OPERATOR_ACCOUNT_ID}/unblock`]: {
        body: { account: { ...accountOf(OPERATOR_ACCOUNT_ID), state: "invited" } },
      },
    });
    const { user } = renderRoute("/admin/accounts", { locale: "en" });
    const t = en.adminAccounts;
    await screen.findByText("Оператор (демо)");
    await openMenu(user, en, "operator@operator.local");
    await user.click(screen.getByRole("menuitem", { name: t.unblock }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: t.unblock }));
    const text = fill(t.unblockedInvited, { email: "operator@operator.local" });
    expect(await screen.findByText(text)).toBeTruthy();
    expect(text).toContain("Send the invitation again if the earlier link has expired.");
  });

  it("подсказка смены почты: письмо на новый адрес — только у приглашённого; у неактивного и заблокированного оно не обещано", async () => {
    const t = ru.adminAccounts;
    const expected = {
      active: t.changeEmailHint,
      invited: `${t.changeEmailHint} ${t.changeEmailInvitedHint}`,
      inactive: t.changeEmailHintIdle,
      blocked: t.changeEmailHintIdle,
    } as const;
    for (const state of ["active", "invited", "inactive", "blocked"] as const) {
      stubAdmin(
        {},
        {
          ...ACCOUNTS,
          organizations: ACCOUNTS.organizations.map((o) => ({
            ...o,
            accounts: o.accounts.map((a) => (a.id === MAKER_ID ? { ...a, state } : a)),
          })),
        },
      );
      const { user } = renderRoute("/admin/accounts", { locale: "ru" });
      await screen.findByText("Оператор (демо)");
      await openMenu(user, ru, "maker@maker.local");
      await user.click(screen.getByRole("menuitem", { name: t.editLoginEmail }));
      const dialog = within(await screen.findByRole("dialog"));
      expect(dialog.getByText(expected[state]), state).toBeTruthy();
      if (state === "inactive" || state === "blocked") {
        expect(dialog.queryByText(t.changeEmailHint), state).toBeNull();
        expect(dialog.queryByText(new RegExp(t.changeEmailInvitedHint)), state).toBeNull();
      }
      cleanup();
    }
  });
});

describe("кабинет администратора: диалоги и строка состояния (ADM-01, ADM-02, ADM-05, AUTH-06)", () => {
  it("«Сохранить» недоступна, пока роль не изменена (ящик IMBC — в «Системе и API → Настройки», admin-organizations.test.tsx)", async () => {
    const rolePath = `${ACCOUNTS_PATH}/${EXPERT_ID}/role`;
    const api = stubAdmin({
      [`PUT ${rolePath}`]: { body: { account: { ...accountOf(EXPERT_ID), role: "director" } } },
    });
    const { user } = renderRoute("/admin/accounts", { locale: "en" });
    const t = en.adminAccounts;
    await screen.findByText("Оператор (демо)");

    await openMenu(user, en, "expert@imbc.local");
    await user.click(screen.getByRole("menuitem", { name: t.editUser }));
    const dialog = within(await screen.findByRole("dialog"));
    const save = () => dialog.getByRole("button", { name: t.save }) as HTMLButtonElement;
    // Роль не менялась — сохранять нечего; вернули прежнюю — снова нечего.
    expect(save().disabled).toBe(true);
    await choose(user, t.role, en.roles.director);
    expect(save().disabled).toBe(false);
    await choose(user, t.role, en.roles.expert);
    expect(save().disabled).toBe(true);
    await choose(user, t.role, en.roles.director);
    await user.click(save());
    expect(await screen.findByText(fill(t.roleChanged, { email: "expert@imbc.local" }))).toBeTruthy();
    expect(sent(api, "PUT", rolePath)).toEqual([{ role: "director" }]);
  });

  it("пока запрос в пути, диалог формы не закрывается (Escape, подложка, «Отмена»); итог приходит на открытый диалог", async () => {
    const path = `${ACCOUNTS_PATH}/${EXPERT_ID}/role`;
    let finish!: (response: Response) => void;
    const api = stubAdmin({
      [`PUT ${path}`]: () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    });
    const { user } = renderRoute("/admin/accounts", { locale: "en" });
    const t = en.adminAccounts;
    await screen.findByText("Оператор (демо)");

    await openMenu(user, en, "expert@imbc.local");
    await user.click(screen.getByRole("menuitem", { name: t.editUser }));
    const dialog = within(await screen.findByRole("dialog"));
    await choose(user, t.role, en.roles.director);
    await user.click(dialog.getByRole("button", { name: t.save }));
    await waitFor(() => expect(sent(api, "PUT", path)).toHaveLength(1));

    expect((dialog.getByRole("button", { name: t.cancel }) as HTMLButtonElement).disabled).toBe(true);
    await user.keyboard("{Escape}");
    await user.click(document.querySelector<HTMLElement>(".final-backdrop")!);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("dialog")).not.toBeNull();

    finish(Response.json({ account: { ...accountOf(EXPERT_ID), role: "director" } }));
    expect(await screen.findByText(fill(t.roleChanged, { email: "expert@imbc.local" }))).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(api, "PUT", path)).toHaveLength(1);
  });

  it("пока запрос блокировки в пути, подтверждение не закрывается (Escape, «Отмена»)", async () => {
    const path = `${ACCOUNTS_PATH}/${MAKER_ID}/block`;
    let finish!: (response: Response) => void;
    stubAdmin({
      [`POST ${path}`]: () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    });
    const { user } = renderRoute("/admin/accounts", { locale: "en" });
    const t = en.adminAccounts;
    await screen.findByText("Оператор (демо)");

    await openMenu(user, en, "maker@maker.local");
    await user.click(screen.getByRole("menuitem", { name: t.block }));
    const confirm = within(await screen.findByRole("alertdialog"));
    await user.click(confirm.getByRole("button", { name: t.block }));
    await waitFor(() =>
      expect((confirm.getByRole("button", { name: t.cancel }) as HTMLButtonElement).disabled).toBe(true),
    );
    await user.keyboard("{Escape}");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("alertdialog")).not.toBeNull();

    finish(Response.json({ account: { ...accountOf(MAKER_ID), state: "blocked" } }));
    expect(await screen.findByText(fill(t.blocked, { email: "maker@maker.local" }))).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("одинаковый итог дважды подряд объявляется заново: строка состояния — новый элемент", async () => {
    const path = `${ACCOUNTS_PATH}/${EXPERT_ID}/invitation`;
    const api = stubAdmin({ [`POST ${path}`]: { status: 202, body: { status: "password_email_queued" } } });
    const { user } = renderRoute("/admin/accounts", { locale: "en" });
    const t = en.adminAccounts;
    await screen.findByText("Оператор (демо)");
    const status = () => document.querySelector('[aria-live="polite"]')!;

    await openMenu(user, en, "expert@imbc.local");
    await user.click(screen.getByRole("menuitem", { name: t.resendInvitation }));
    const first = (await screen.findByText(t.invitationResent)).closest('[data-slot="alert"]')!;
    await waitFor(() => expect(listCalls(api)).toHaveLength(2));

    await openMenu(user, en, "expert@imbc.local");
    await user.click(screen.getByRole("menuitem", { name: t.resendInvitation }));
    await waitFor(() => expect(sent(api, "POST", path)).toHaveLength(2));
    // Тот же текст, но прежний элемент заменён: программа чтения с экрана видит добавление и читает снова.
    await waitFor(() => expect(first.isConnected).toBe(false));
    const second = status().querySelector('[data-slot="alert"]')!;
    expect(second.textContent).toBe(t.invitationResent);
    expect(second).not.toBe(first);
    expect(status().querySelectorAll('[data-slot="alert"]')).toHaveLength(1);
  });

});
