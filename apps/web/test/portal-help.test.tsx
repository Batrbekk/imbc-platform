import { screen, within, waitFor } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { catalogDownloadContext } from "@imbc/contracts";
import { renderRoute } from "./support/render";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import type { Me } from "@/lib/session";
import en from "../messages/en.json";
const actor = (role: Me["user"]["role"]): Me => ({
  user: {
    id: "10000000-0000-4000-8000-000000000001",
    organizationId: "10000000-0000-4000-8000-000000000002",
    email: "reader@qa.local",
    fullName: "QA",
    role,
    organizationType: role === "administrator" ? "imbc" : "operator",
    locale: "en",
  },
  gates: { mfa: true, responsibility: true },
  homePath: role === "operator" ? "/dashboard" : "/admin/accounts",
});
const items = [
  {
    id: "a0000000-0000-4000-8000-000000000001",
    title: "Where are my pumps?",
    content: "Search by product.",
    category: "catalogue",
  },
  {
    id: "b0000000-0000-4000-8000-000000000002",
    title: "How to reply?",
    content: "Open a thread.",
    category: "inquiries",
  },
];
describe("Role help", () => {
  it("searches the role's published answers, resets and opens a support inquiry; no invented email", async () => {
    mockSmallScreen(false);
    const me = actor("operator");
    const fetch = stubApi({
      "GET /api/auth/me": { body: me },
      "GET /api/v1/help": { body: { items, supportEmail: null } },
    });
    const { user } = renderRoute("/help", { locale: "en" });
    await screen.findByRole("heading", { name: "Portal help" });
    expect(
      fetch.mock.calls.some(
        ([p, i]) =>
          String(p).includes("/v1/help?language=en") &&
          new Headers(i?.headers).get("x-imbc-help-context") === catalogDownloadContext(me.user),
      ),
    ).toBe(true);
    const faq = document.querySelector(".help-faq-card")! as HTMLElement;
    expect(within(faq).getByRole("region").textContent).toContain("Search by product.");
    await user.click(within(faq).getByRole("button", { name: /How to reply/ }));
    expect(within(faq).getByRole("region").textContent).toContain("Open a thread.");
    const search = screen.getByRole("searchbox");
    await user.type(search, "absent");
    expect(within(faq).queryByText("Where are my pumps?")).toBeNull();
    await user.click(within(faq).getByRole("button", { name: "Clear filters" }));
    expect(within(faq).getByText("Where are my pumps?")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Contact support" }).getAttribute("href")).toBe(
      "/operator/requests?compose=imbc",
    );
    expect(document.querySelector('a[href^="mailto:"]')).toBeNull();
  });
  it.each([null, "help@example.local"])("QA-06: manufacturer sees the placeholder only until an email is configured (%s)", async email => {
    mockSmallScreen(false);
    stubApi({ "GET /api/auth/me": { body: actor("manufacturer") }, "GET /api/v1/help": { body: { items, supportEmail: email } } });
    renderRoute("/help", { locale: "en" });
    await screen.findByRole("heading", { name: "Portal help" });
    if (email) {
      expect(screen.getByRole("link", { name: en.portalHelp.write }).getAttribute("href")).toBe("mailto:" + email);
      expect(screen.queryByText(en.portalHelp.supportPending)).toBeNull();
    } else {
      expect(screen.getByText(en.portalHelp.supportPending)).toBeTruthy();
      expect(document.querySelector('a[href^="mailto:"]')).toBeNull();
    }
  });
  it("admin can draft without pretending to publish; checks all translations and an audience before sending", async () => {
    mockSmallScreen(false);
    const fetch = stubApi({
      "GET /api/auth/me": { body: actor("administrator") },
      "GET /api/v1/admin/help": { body: { items: [], supportEmail: null, contactVersion: 0 } },
    });
    const { user } = renderRoute("/admin/content/help", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Add article" }));
    const d = await screen.findByRole("dialog");
    // 01.12.2026: статус — чипы-переключатели прототипа (`editorial-check`), а не нативный select.
    // A-33: the language fields carry «*» only for publication; a draft names its own rule.
    await user.type(within(d).getByRole("textbox", { name: "Title" }), "New title");
    await user.click(within(d).getByRole("radio", { name: "Published" }));
    await user.click(within(d).getByRole("button", { name: "Save" }));
    expect(within(d).getByRole("textbox", { name: "Title" }).getAttribute("aria-invalid")).toBeNull();
    expect(within(d).getByRole("textbox", { name: "Article text" }).getAttribute("aria-invalid")).toBe("true");
    expect(d.querySelectorAll(".editorial-tab-error")).toHaveLength(3);
    await user.click(within(d).getByRole("checkbox", { name: en.portal.roles.operator }));
    await user.type(within(d).getByRole("textbox", { name: "Article text" }), "English text");
    await user.click(within(d).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(document.activeElement?.id).toBe("ed-title-ru"));
    expect(d.querySelectorAll(".editorial-tab-error")).toHaveLength(2);
    expect(fetch.mock.calls.some(([, i]) => i?.method === "PUT")).toBe(false);
    await user.click(within(d).getByRole("radio", { name: "Draft" }));
    expect(d.querySelector("[aria-invalid=true]")).toBeNull();
    expect(d.querySelectorAll(".editorial-tab-error")).toHaveLength(0);
  });
  it("A-33: an empty draft is refused at the fields — roles first, then the text of the open tab; nothing is sent", async () => {
    mockSmallScreen(false);
    const fetch = stubApi({
      "GET /api/auth/me": { body: actor("administrator") },
      "GET /api/v1/admin/help": { body: { items: [], supportEmail: null, contactVersion: 0 } },
    });
    const { user } = renderRoute("/admin/content/help", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Add article" }));
    const d = await screen.findByRole("dialog");
    await user.click(within(d).getByRole("button", { name: "Save" }));
    const roles = within(d).getByRole("group", { name: /roles/i });
    const title = within(d).getByRole("textbox", { name: "Title" });
    const body = within(d).getByRole("textbox", { name: "Article text" });
    for (const [control, message] of [[roles, en.portalHelp.rolesRequired], [title, en.portalHelp.titleRequired], [body, en.portalHelp.bodyRequired]] as const) {
      expect(control.getAttribute("aria-invalid")).toBe("true");
      expect(document.getElementById(control.getAttribute("aria-describedby")!)?.textContent).toBe(message);
    }
    await waitFor(() => expect(document.activeElement).toBe(within(roles).getAllByRole("checkbox")[0]));
    expect(d.querySelectorAll(".editorial-tab-error")).toHaveLength(1);
    expect(fetch.mock.calls.some(([, i]) => i?.method === "PUT")).toBe(false);
    await user.click(within(d).getByRole("checkbox", { name: en.portal.roles.operator }));
    expect(roles.getAttribute("aria-invalid")).toBeNull();
    await user.type(title, " ");
    expect(title.getAttribute("aria-invalid")).toBe("true");
    await user.type(title, "Draft title");
    await user.click(within(d).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(document.activeElement).toBe(body));
    expect(title.getAttribute("aria-invalid")).toBeNull();
    expect(within(d).getByText(en.portalHelp.bodyRequired)).toBeTruthy();
    await user.type(within(d).getByRole("textbox", { name: "Article text" }), "Draft text");
    expect(within(d).queryByText(en.portalHelp.rolesRequired)).toBeNull();
    await user.click(within(d).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fetch.mock.calls.some(([, i]) => i?.method === "PUT")).toBe(true));
  });
  it("keeps the admin registry read-only on the approved phone layout",async()=>{
    mockSmallScreen(true);stubApi({"GET /api/auth/me":{body:actor("administrator")},"GET /api/v1/admin/help":{body:{items:[],supportEmail:null,contactVersion:0}}});
    renderRoute("/admin/content/help",{locale:"en"});await screen.findByRole("heading",{name:"Help Centre"});
    expect(screen.queryByRole("button",{name:"Add article"})).toBeNull();expect(screen.queryByRole("button",{name:"Edit"})).toBeNull();
  });
});
