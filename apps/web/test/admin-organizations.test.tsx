// «Пользователи → Организации» и ящик IMBC в «Системе и API → Настройки» по прототипу (ADM-03, ADM-05, GEN-05, раздел 8.2).
import type { AdminAccounts, AdminOrganization } from "@imbc/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, type Mock } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { type ApiReply, problem, stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const ADMIN: Me = {
  user: { id: id(1), email: "admin@imbc.local", fullName: "Synthetic Admin", role: "administrator", organizationId: id(2), organizationType: "imbc", locale: "en" },
  gates: { mfa: true, responsibility: true },
  homePath: "/admin/overview",
  otpDelivery: "email",
};
const account = (n: number, role: "operator" | "observer" | "expert" | "manufacturer", state: "active" | "invited" | "blocked" = "active") => ({
  id: id(100 + n),
  email: `person${n}@example.local`,
  fullName: `Person ${n}`,
  role,
  state,
  lastSignInAt: null,
});
const org = (n: number, name: string, type: AdminOrganization["type"], isMajorOperator: boolean, accounts: AdminOrganization["accounts"]): AdminOrganization => ({
  id: id(n),
  name,
  type,
  isMajorOperator,
  accounts,
});
const ACCOUNTS: AdminAccounts = {
  imbcMailbox: "imbc@example.local",
  organizations: [
    org(2, "IMBC", "imbc", false, [account(1, "expert")]),
    org(10, "Synthetic Operator", "operator", true, [account(2, "operator"), account(3, "operator", "invited")]),
    org(11, "Second Operator", "operator", false, []),
    org(20, "Synthetic Observer", "observer", false, [account(4, "observer", "blocked")]),
    org(30, "Synthetic Manufacturer LLP", "manufacturer", false, [account(5, "manufacturer")]),
  ],
};
const ACCESS = { items: [{ id: id(10), activeKeys: 1 }, { id: id(11), activeKeys: 0 }] };
const stub = (handlers: Record<string, ApiReply> = {}, accounts: AdminAccounts = ACCOUNTS) =>
  stubApi({
    "GET /api/auth/me": { body: ADMIN },
    "GET /api/v1/admin/accounts": { body: accounts },
    "GET /api/v1/admin/portal/operator-access": { body: ACCESS },
    ...handlers,
  });
const sent = (api: Mock<typeof fetch>, method: string, path: string) =>
  api.mock.calls
    .filter(([url, init]) => String(url) === path && init?.method === method)
    .map(([, init]) => (init?.body ? JSON.parse(String(init.body)) : undefined));
const t = en.adminOrganizations;
const rowOf = (name: string) => screen.getByRole("button", { name }).closest("tr")!;

describe("Users → Organizations (ADM-03, prototype admin-access.js)", () => {
  it("lists only operator and observer organisations with the prototype's KPIs, columns and API access", async () => {
    const api = stub();
    renderRoute("/admin/accounts?tab=organizations", { locale: "en" });
    await screen.findByRole("button", { name: "Synthetic Operator" });
    expect(screen.getByRole("heading", { level: 1, name: en.adminUsers.title })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: t.title })).toBeTruthy();
    expect(screen.getByRole("tab", { name: en.adminUsers.organizations }).getAttribute("aria-selected")).toBe("true");
    const kpi = (key: string) => document.querySelector(`[data-organizations-kpi="${key}"] .kpi-value`)?.textContent;
    expect([kpi("total"), kpi("operators"), kpi("observers"), kpi("activeAccounts")]).toEqual(["3", "2", "1", "1"]);
    expect(screen.getByText("Primary operators: 1")).toBeTruthy();
    // P2-18: the KPI counts active accounts, the column all of them; the caption gives the column's total.
    const listedAccounts = [...document.querySelectorAll("tbody tr")].reduce((n, row) => n + Number(row.querySelectorAll("td")[3]?.textContent ?? 0), 0);
    expect(document.querySelector('[data-organizations-kpi="activeAccounts"] .admin-kpi-caption')?.textContent).toBe(
      t.accountsTotal.replace("{n}", String(listedAccounts)),
    );
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([t.name, t.type, t.main, t.accountsCount, t.api, expect.any(String)]);
    // IMBC and manufacturers are not in this list (prototype); their accounts stay on the Accounts tab.
    expect(screen.queryByRole("button", { name: "IMBC" })).toBeNull();
    expect(screen.queryByText("Synthetic Manufacturer LLP")).toBeNull();
    const cells = (name: string) => [...rowOf(name).querySelectorAll("td")].map((c) => c.textContent);
    expect(cells("Synthetic Operator").slice(1, 5)).toEqual([en.adminAccounts.typeValue.operator, t.yes, "2", t.issued]);
    expect(cells("Second Operator").slice(1, 5)).toEqual([en.adminAccounts.typeValue.operator, t.no, "0", t.notIssued]);
    expect(cells("Synthetic Observer").slice(1, 5)).toEqual([en.adminAccounts.typeValue.observer, t.no, "1", "—"]);
    // The access count is read with the catalogue session context, never a key prefix or secret.
    const access = api.mock.calls.find(([url]) => String(url) === "/api/v1/admin/portal/operator-access");
    expect(new Headers(access?.[1]?.headers).get("x-imbc-catalog-context")).toBeTruthy();
  });

  it("filters by type and primary operator, then resets", async () => {
    stub();
    const { user } = renderRoute("/admin/accounts?tab=organizations", { locale: "en" });
    await screen.findByRole("button", { name: "Synthetic Operator" });
    await user.type(screen.getByPlaceholderText(t.search), "observer");
    expect(screen.queryByRole("button", { name: "Synthetic Operator" })).toBeNull();
    expect(screen.getByRole("button", { name: "Synthetic Observer" })).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: t.reset })[0]!);
    expect(await screen.findByRole("button", { name: "Second Operator" })).toBeTruthy();
  });

  it("adds an organisation in the portal panel: name error before posting, duplicate at the field, canonical 409 keeps the inputs", async () => {
    const path = "/api/v1/admin/organizations";
    let reply: "exists" | "canonical" | "ok" = "exists";
    const api = stub({
      [`POST ${path}`]: (_url, init) => {
        if (reply === "exists") return Response.json({ code: "organization_exists", status: 409 }, { status: 409 });
        if (reply === "canonical") return Response.json({ code: "major_operator_not_canonical", status: 409 }, { status: 409 });
        const input = JSON.parse(String(init?.body));
        return Response.json({ organization: { id: id(12), name: input.name, type: input.type, isMajorOperator: input.isMajorOperator } }, { status: 201 });
      },
    });
    const { user } = renderRoute("/admin/accounts?tab=organizations", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: t.add }));
    const panel = within(await screen.findByRole("dialog", { name: t.add }));
    // Operator by default; the primary-operator mark is only available to an operator (GEN-05).
    expect((panel.getByRole("radio", { name: en.adminAccounts.typeValue.operator }) as HTMLInputElement).checked).toBe(true);
    await user.click(panel.getByRole("radio", { name: en.adminAccounts.typeValue.observer }));
    expect((panel.getByRole("checkbox", { name: t.main }) as HTMLInputElement).disabled).toBe(true);
    await user.click(panel.getByRole("radio", { name: en.adminAccounts.typeValue.operator }));
    await user.click(panel.getByRole("checkbox", { name: t.main }));

    await user.type(panel.getByLabelText(t.orgName + " *"), "N");
    await user.click(panel.getByRole("button", { name: t.create }));
    expect(await panel.findByText(t.enterName)).toBeTruthy();
    expect(sent(api, "POST", path)).toEqual([]);

    await user.type(panel.getByLabelText(t.orgName + " *"), "ew Operator");
    await user.type(panel.getByLabelText(t.domain), "ops.example.local");
    await user.click(panel.getByRole("button", { name: t.create }));
    expect(await panel.findByText(en.adminOrganizationDetail.duplicate)).toBeTruthy();
    expect(sent(api, "POST", path)).toEqual([{ name: "New Operator", type: "operator", isMajorOperator: true, note: "ops.example.local" }]);

    reply = "canonical";
    await user.click(panel.getByRole("button", { name: t.create }));
    expect(await panel.findByText(en.adminAccounts.errors.major_operator_not_canonical)).toBeTruthy();
    expect((panel.getByLabelText(t.orgName + " *") as HTMLInputElement).value).toBe("New Operator");
    expect((panel.getByRole("checkbox", { name: t.main }) as HTMLInputElement).checked).toBe(true);

    reply = "ok";
    await user.click(panel.getByRole("checkbox", { name: t.main }));
    await user.click(panel.getByRole("button", { name: t.create }));
    expect(await screen.findByText(t.added)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(api, "POST", path).at(-1)).toEqual({ name: "New Operator", type: "operator", isMajorOperator: false, note: "ops.example.local" });
  });

  it("opens the record, edits the note and the primary-operator mark from the row menu, and closes on a concurrent change", async () => {
    const path = "/api/v1/admin/organizations/" + id(11);
    let value = { id: id(11), name: "Second Operator", type: "operator", isMajorOperator: false, note: "", members: 0, canEdit: true, canRename: true };
    let conflict = false;
    const api = stub({
      [`GET ${path}`]: () => Response.json(value),
      [`PUT ${path}`]: (_url, init) => {
        if (conflict) return Response.json({ code: "organization_changed", status: 409 }, { status: 409 });
        const change = JSON.parse(String(init?.body));
        value = { ...value, name: change.name, note: change.note };
        return Response.json(value);
      },
      [`PUT ${path}/major-operator`]: (_url, init) => {
        value = { ...value, isMajorOperator: JSON.parse(String(init?.body)).isMajorOperator };
        return Response.json({ organization: { id: value.id, name: value.name, type: "operator", isMajorOperator: value.isMajorOperator } });
      },
    });
    const { user } = renderRoute("/admin/accounts?tab=organizations", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Second Operator" }));
    let panel = within(await screen.findByRole("dialog", { name: "Second Operator" }));
    expect(await panel.findByText(t.notIssued)).toBeTruthy();
    await user.click(panel.getByRole("button", { name: en.adminOrganizationDetail.close }));

    const menu = () => rowOf("Second Operator").querySelector<HTMLElement>("[data-row-menu], .row-menu-trigger, [aria-haspopup]")!;
    await user.click(menu());
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([t.edit, t.invite, t.goKeys, t.delete]);
    await user.click(screen.getByRole("menuitem", { name: t.edit }));
    panel = within(await screen.findByRole("dialog", { name: t.editTitle }));
    // The type is fixed after creation (delta v1.4): the radios are shown but disabled.
    expect((panel.getByRole("radio", { name: en.adminAccounts.typeValue.operator }) as HTMLInputElement).disabled).toBe(true);
    await user.type(panel.getByLabelText(t.domain), "second.example.local");
    await user.click(panel.getByRole("checkbox", { name: t.main }));
    await user.click(panel.getByRole("button", { name: t.save }));
    expect(await screen.findByText(t.saved)).toBeTruthy();
    expect(sent(api, "PUT", path)).toEqual([{ name: "Second Operator", note: "second.example.local", expected: { name: "Second Operator", note: "" } }]);
    expect(sent(api, "PUT", path + "/major-operator")).toEqual([{ isMajorOperator: true }]);

    conflict = true;
    await user.click(menu());
    await user.click(screen.getByRole("menuitem", { name: t.edit }));
    panel = within(await screen.findByRole("dialog", { name: t.editTitle }));
    await user.type(panel.getByLabelText(t.domain), "x");
    await user.click(panel.getByRole("button", { name: t.save }));
    expect(await screen.findByText(en.adminOrganizationDetail.changed)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("opens KPO's editor even while its permissions are loading; its canonical name stays read-only when saving the note", async () => {
    const kpo = org(10, "KPO", "operator", true, [account(2, "operator")]);
    const uri = "/api/v1/admin/organizations/" + kpo.id;
    const record = { id: kpo.id, name: "KPO", type: "operator", isMajorOperator: true, members: 1, note: "before", canEdit: true, canRename: false };
    let reply!: (value: Response) => void;
    const delayed = new Promise<Response>((resolve) => { reply = resolve; });
    const api = stub({
      [`GET ${uri}`]: () => delayed,
      [`PUT ${uri}`]: () => Response.json({ ...record, note: "after" }),
    }, { ...ACCOUNTS, organizations: [kpo] });
    const { user } = renderRoute("/admin/accounts?tab=organizations", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Actions for KPO" }));
    await user.click(screen.getByRole("menuitem", { name: t.edit }));
    const loading = within(await screen.findByRole("dialog", { name: t.editTitle }));
    expect(loading.getByRole("status").textContent).toContain(en.adminOrganizationDetail.loading);
    expect(loading.queryByRole("button", { name: t.save })).toBeNull();
    reply(Response.json(record));
    const note = await screen.findByLabelText(t.domain);
    expect((screen.getByLabelText(t.orgName + " *") as HTMLInputElement).readOnly).toBe(true);
    await user.clear(note);
    await user.type(note, "after");
    await user.click(screen.getByRole("button", { name: t.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(api, "PUT", uri)).toEqual([{ name: "KPO", note: "after", expected: { name: "KPO", note: "before" } }]);
    expect(sent(api, "PUT", uri + "/major-operator")).toEqual([]);
  });

  it("deletes an organisation without active accounts after the portal alert; refusals close the panel (ADM-03, DBML 28.11)", async () => {
    const remove = (n: number) => "/api/v1/admin/organizations/" + id(n);
    let refuse = false;
    const api = stub({
      [`DELETE ${remove(20)}`]: () =>
        refuse
          ? Response.json({ code: "organization_has_accounts", status: 409 }, { status: 409 })
          : Response.json({ organization: { id: id(20), deletedAt: "2026-11-30T12:00:00.000Z", revokedKeys: 0 } }),
    });
    const { user } = renderRoute("/admin/accounts?tab=organizations", { locale: "en" });
    const menuOf = async (name: string) => {
      await user.click((await waitFor(() => rowOf(name))).querySelector<HTMLElement>("[data-row-menu], .row-menu-trigger, [aria-haspopup]")!);
      return screen.getAllByRole("menuitem").map((i) => i.textContent);
    };
    // Active or invited accounts and the primary operator hide «Delete»; blocked accounts do not count (prototype).
    expect(await menuOf("Synthetic Operator")).not.toContain(t.delete);
    await user.keyboard("{Escape}");
    expect(await menuOf("Synthetic Observer")).toContain(t.delete);
    await user.click(screen.getByRole("menuitem", { name: t.delete }));
    let panel = within(await screen.findByRole("alertdialog", { name: t.deleteTitle }));
    expect(panel.getByText("Synthetic Observer")).toBeTruthy();
    expect(panel.getByText(t.deleteBody)).toBeTruthy();
    await user.click(panel.getByRole("button", { name: t.cancel }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent(api, "DELETE", remove(20))).toEqual([]);

    await menuOf("Synthetic Observer");
    await user.click(screen.getByRole("menuitem", { name: t.delete }));
    panel = within(await screen.findByRole("alertdialog", { name: t.deleteTitle }));
    const before = api.mock.calls.filter(([url]) => String(url) === "/api/v1/admin/accounts").length;
    await user.click(panel.getByRole("button", { name: t.delete }));
    expect(await screen.findByText(t.deleted)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent(api, "DELETE", remove(20))).toEqual([undefined]);
    await waitFor(() => expect(api.mock.calls.filter(([url]) => String(url) === "/api/v1/admin/accounts").length).toBeGreaterThan(before));

    refuse = true;
    await menuOf("Synthetic Observer");
    await user.click(screen.getByRole("menuitem", { name: t.delete }));
    panel = within(await screen.findByRole("alertdialog", { name: t.deleteTitle }));
    await user.click(panel.getByRole("button", { name: t.delete }));
    expect(await screen.findByText(t.hasAccounts)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("“View API keys” opens System and API for that operator", async () => {
    stub({ "GET /api/v1/admin/portal/operators": { body: { items: [{ id: id(10), name: "Synthetic Operator", type: "operator" }] } } });
    const { user } = renderRoute("/admin/accounts?tab=organizations", { locale: "en" });
    await user.click((await waitFor(() => rowOf("Synthetic Operator"))).querySelector<HTMLElement>("[data-row-menu], .row-menu-trigger, [aria-haspopup]")!);
    await user.click(screen.getByRole("menuitem", { name: t.goKeys }));
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe("/admin/system?org=" + id(10)));
  });
});

describe("IMBC mailbox in System and API → Settings (section 8.2)", () => {
  it("shows the address, saves a normalised change, clears it with null and rejects an invalid address at the field", async () => {
    const path = "/api/v1/admin/imbc-mailbox";
    const api = stub({
      "GET /api/v1/admin/portal/settings": { body: { version: 1, maxFileMb: 25, formats: ["PDF"], idleMinutes: 30 } },
      [`PUT ${path}`]: (_url, init) => Response.json({ imbcMailbox: JSON.parse(String(init?.body)).email }),
    });
    const { user } = renderRoute("/admin/system?tab=settings", { locale: "ru" });
    const a = ru.adminAccounts;
    const field = (await screen.findByLabelText(a.email)) as HTMLInputElement;
    expect(field.value).toBe("imbc@example.local");
    const save = () => within(document.querySelector("[data-admin-mailbox]") as HTMLElement).getByRole("button", { name: a.save }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    await user.clear(field);
    await user.type(field, "bad@");
    await user.click(save());
    expect(await screen.findByText(a.fieldErrors.email)).toBeTruthy();
    expect(sent(api, "PUT", path)).toEqual([]);
    await user.clear(field);
    await user.type(field, " Other@Example.local ");
    await user.click(save());
    expect(await screen.findByText(a.mailboxSaved)).toBeTruthy();
    await user.clear(field);
    await user.click(save());
    expect(await screen.findByText(a.mailboxCleared)).toBeTruthy();
    expect(sent(api, "PUT", path)).toEqual([{ email: "other@example.local" }, { email: null }]);
  });

  it("a refused save is reported in the card", async () => {
    stub({
      "GET /api/v1/admin/portal/settings": { body: { version: 1, maxFileMb: 25, formats: ["PDF"], idleMinutes: 30 } },
      "PUT /api/v1/admin/imbc-mailbox": problem(403, "forbidden"),
    });
    const { user } = renderRoute("/admin/system?tab=settings", { locale: "en" });
    const field = await screen.findByLabelText(en.adminAccounts.email);
    await user.type(field, "x");
    await user.click(within(document.querySelector("[data-admin-mailbox]") as HTMLElement).getByRole("button", { name: en.adminAccounts.save }));
    expect(await screen.findByText(en.adminAccounts.errors.forbidden)).toBeTruthy();
  });
});
