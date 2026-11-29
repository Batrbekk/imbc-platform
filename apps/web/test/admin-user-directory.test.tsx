import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { AccountState, AdminAccount, AdminAccounts, Locale } from "@imbc/contracts";
import type { Me } from "@/lib/session";
import { stubApi, problem } from "./support/api";
import { renderRoute } from "./support/render";
import { mockSmallScreen } from "./support/media";
import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";

const id = (n: number) => "30000000-0000-4000-8000-" + String(n).padStart(12, "0");
const actor: Me = {
  user: {
    id: id(1),
    organizationId: id(900),
    organizationType: "imbc",
    role: "administrator",
    email: "admin@directory.local",
    fullName: "Local administrator",
    locale: "en",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/admin/accounts",
  otpDelivery: "email",
};
const messages = { en, kk, ru };
const me = {
  "GET /api/auth/me": { body: actor },
  "GET /api/v1/notifications": { body: { items: [], unread: 0, total: 0 } },
};
const users = (count = 23): AdminAccounts => {
  const accounts: AdminAccount[] = Array.from({ length: count }, (_, i) => ({
    id: id(2 + i),
    role: "operator",
    state: (["active", "invited", "blocked", "inactive"] as AccountState[])[i % 4],
    email: `person${i + 1}@example.local`,
    fullName: `Person ${i + 1}`,
    lastSignInAt: null,
  }));
  return {
    imbcMailbox: null,
    organizations: [
      { id: id(700), type: "operator", name: "Local Operations", isMajorOperator: false, accounts },
      {
        id: id(701),
        type: "observer",
        name: "Observer Unit",
        isMajorOperator: false,
        accounts: [
          {
            id: id(300),
            role: "observer",
            state: "active",
            email: "observer@example.local",
            fullName: "Watch User",
            lastSignInAt: "2026-11-20T10:00:00Z",
          },
        ],
      },
    ],
  };
};
function setup(data = users()) {
  return stubApi({ ...me, "GET /api/v1/admin/accounts": { body: data } });
}
const requests = (calls: readonly (readonly unknown[])[]) =>
  calls.map(([url, init]) => [(init as RequestInit | undefined)?.method ?? "GET", String(url)]);
describe("Administrator account directory", () => {
  it.each(["kk", "ru", "en"] as Locale[])(
    "renders live counts and recipient details in %s, separates the migration route",
    async (locale) => {
      setup();
      const { user, router } = renderRoute("/admin/accounts", { locale });
      const t = messages[locale].adminUsers;
      await screen.findByRole("heading", { level: 1, name: t.title });
      await screen.findByRole("table");
      expect(document.querySelector('[data-users-kpi="total"] .kpi-value')?.textContent).toBe("24");
      expect(document.querySelector('[data-users-kpi="active"] .kpi-value')?.textContent).toBe("7");
      const query = screen.getByRole("searchbox", { name: t.search });
      await user.type(query, "observer unit");
      await user.click(screen.getByRole("button", { name: "Watch User" }));
      const modal = within(screen.getByRole("dialog", { name: "Watch User" }));
      expect(modal.getByText("observer@example.local")).toBeTruthy();
      expect(modal.getByText("Observer Unit")).toBeTruthy();
      await user.keyboard("{Escape}");
      await user.click(screen.getByRole("tab", { name: t.invitations }));
      await waitFor(() => expect(router.state.location.pathname).toBe("/admin/migration-invitations"));
    },
  );
  it("paginates the actual directory, filters by status from the overview and searches without modifying the URL", async () => {
    setup();
    const { user, router } = renderRoute("/admin/accounts?state=blocked", { locale: "en" });
    await screen.findByRole("table");
    expect(within(screen.getByRole("table")).queryByText("Watch User")).toBeNull();
    expect(within(screen.getByRole("table")).getAllByText(en.adminAccounts.stateValue.blocked)).toHaveLength(6);
    await user.click(screen.getByRole("button", { name: en.adminUsers.reset }));
    const page = screen.getByRole("table");
    expect(within(page).getAllByRole("row")).toHaveLength(21);
    await user.click(screen.getByRole("button", { name: en.portal.ui.nextPage }));
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(5);
    await user.type(screen.getByRole("searchbox"), "PERSON23@");
    expect(within(screen.getByRole("table")).getByText("person23@example.local")).toBeTruthy();
    expect(router.state.location.search).not.toContain("PERSON23");
    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "not in this directory");
    expect(await screen.findByRole("heading", { name: en.adminUsers.noMatches })).toBeTruthy();
  });
  it("binds invitations to the selected role and real organization; duplicates remain editable and never expose a bearer link", async () => {
    // jsdom has no layout. Match a visible field inside the real, scrollable dialog body.
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const body = this.classList.contains("dialog-body");
      return {
        left: 10,
        top: body ? 0 : 20,
        right: 500,
        bottom: body ? 600 : 55,
        width: 490,
        height: body ? 600 : 35,
        x: 10,
        y: body ? 0 : 20,
        toJSON() {},
      } as DOMRect;
    });
    onTestFinished(() => rect.mockRestore());
    const data = users(2);
    data.organizations.push({
      id: id(702),
      name: "Private Manufacturer",
      type: "manufacturer",
      isMajorOperator: false,
      accounts: [],
    });
    const posted: unknown[] = [];
    stubApi({
      ...me,
      "GET /api/v1/admin/accounts": { body: data },
      "POST /api/v1/admin/accounts": (_url, init) => {
        const body = JSON.parse(String(init?.body));
        posted.push(body);
        if (posted.length === 1)
          return new Response(
            JSON.stringify({ type: "about:blank", title: "email_exists", status: 409, code: "email_exists" }),
            { status: 409, headers: { "content-type": "application/problem+json" } },
          );
        return new Response(
          JSON.stringify({
            account: {
              id: id(600),
              email: body.email,
              fullName: body.fullName,
              role: body.role,
              state: "invited",
              lastSignInAt: null,
            },
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      },
    });
    const { user } = renderRoute("/admin/accounts", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.adminAccounts.inviteUser }));
    const dlg = within(await screen.findByRole("dialog"));
    const email = dlg.getByRole("textbox", { name: new RegExp(en.adminAccounts.email, "i") });
    await user.type(dlg.getByRole("textbox", { name: new RegExp(en.adminAccounts.name, "i") }), "Synthetic Recipient");
    await user.type(email, "first@example.local");
    await user.click(dlg.getByRole("button", { name: en.adminAccounts.role }));
    const options = within(screen.getByRole("listbox"));
    expect(options.queryByRole("option", { name: en.roles.manufacturer })).toBeNull();
    await user.click(options.getByRole("option", { name: en.roles.observer }));
    await user.click(dlg.getByRole("button", { name: en.adminAccounts.organization }));
    const orgs = within(screen.getByRole("listbox"));
    expect(orgs.queryByRole("option", { name: "Local Operations" })).toBeNull();
    expect(orgs.queryByRole("option", { name: "Private Manufacturer" })).toBeNull();
    await user.click(orgs.getByRole("option", { name: "Observer Unit" }));
    await user.click(dlg.getByRole("button", { name: en.adminAccounts.invite }));
    expect(await dlg.findByText(en.adminAccounts.errors.email_exists)).toBeTruthy();
    expect(dlg.getByRole("textbox", { name: new RegExp(en.adminAccounts.name, "i") })).toHaveProperty(
      "value",
      "Synthetic Recipient",
    );
    await user.clear(email);
    await user.type(email, "recipient@example.local");
    await user.click(dlg.getByRole("button", { name: en.adminAccounts.invite }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posted).toEqual(
      ["first@example.local", "recipient@example.local"].map((email) => ({
        email,
        fullName: "Synthetic Recipient",
        role: "observer",
        organizationId: id(701),
      })),
    );
    expect(document.querySelector('a[href*="token"],input[name="inviteLink"]')).toBeNull();
  });
  it("drops an open invitation on phone, keeps read-only cards and never posts when a stale form is submitted", async () => {
    const media = mockSmallScreen(false),
      api = setup(users(2));
    const { user } = renderRoute("/admin/accounts", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.adminAccounts.inviteUser }));
    const old = screen.getByRole("dialog").querySelector("form")!;
    media.set(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: en.adminAccounts.inviteUser })).toBeNull();
    fireEvent.submit(old);
    const list = screen.getByRole("list", { name: en.adminUsers.accounts });
    await user.click(within(list).getByRole("button", { name: "Person 1" }));
    expect(within(screen.getByRole("dialog")).getByText("person1@example.local")).toBeTruthy();
    expect(requests(api.mock.calls).filter(([method]) => method !== "GET")).toEqual([]);
  });
  it("shows a failed response as an error without counter values or an empty success receipt", async () => {
    stubApi({ ...me, "GET /api/v1/admin/accounts": problem(503, "unavailable") });
    renderRoute("/admin/accounts", { locale: "en" });
    expect(await screen.findByText(en.adminAccounts.loadError)).toBeTruthy();
    expect(document.querySelector("[data-users-kpi], [data-cabinet-result=admin-accounts]")).toBeNull();
  });
});
