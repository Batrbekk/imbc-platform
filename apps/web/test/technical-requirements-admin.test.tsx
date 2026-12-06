import { preparedTechnicalRequirementsStatement, type TechnicalRequirementsAdminDetail } from "@imbc/contracts";
import { focusManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const route = "/imbc/forecast/standards";
const api = "/api/v1/imbc/technical-requirements/products";
const dictionary = "/api/v1/dictionaries/commodity_group/choices";
const id = (suffix: number) => `00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const session: Me = {
  user: {
    id: id(1),
    organizationId: id(2),
    role: "expert",
    organizationType: "imbc",
    fullName: null,
    email: "administration@requirements.local",
    locale: "en",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/admin/accounts",
};
const reviewer = { expectedAccountId: session.user.id, expectedOrganizationId: session.user.organizationId };
const date = "2026-11-18T00:00:00Z";
const str = { id: id(11), kind: "str", uploadedAt: date, removedAt: null } as const;
const ktre = { id: id(12), kind: "ktre", uploadedAt: date, removedAt: null } as const;
const historical = { id: id(13), kind: "str", uploadedAt: "2026-11-17T00:00:00Z", removedAt: date } as const;
const initial: TechnicalRequirementsAdminDetail["product"] = {
  id: id(4),
  commodityGroupId: id(5),
  productLabel: "Synthetic valve",
  createdAt: date,
  retiredAt: null,
  files: [str],
};
const choices = {
  items: [{ id: initial.commodityGroupId, code: "fixture", name: "Synthetic commodity group", parentCode: null }],
  total: 1,
  page: 1,
  pageSize: 100,
};
const list = (product: typeof initial | null, current = reviewer) => ({
  mode: "products",
  items: product ? [product] : [],
  nextAfter: null,
  reviewer: current,
});
const detail = (product: typeof initial, history: TechnicalRequirementsAdminDetail["history"] = [str, historical]) => ({
  mode: "product",
  product,
  history,
  nextAfter: null,
  reviewer,
});

afterEach(() => focusManager.setFocused(undefined));

describe("technical requirements administration", () => {
  it("reloads history from its first page if a second expert replaces the live STR", async () => {
    const newer = { ...str, id: id(14), uploadedAt: "2026-11-19T00:00:00Z" };
    const oldNowRemoved = { ...str, removedAt: newer.uploadedAt };
    const cursors: Array<string | null> = [];
    let replaced = false;
    const t = en.technicalRequirementsAdmin;
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${dictionary}`]: { body: choices },
      [`GET ${api}`]: url => {
        expect(url.searchParams.get("expectedAccountId")).toBe(reviewer.expectedAccountId);
        expect(url.searchParams.get("expectedOrganizationId")).toBe(reviewer.expectedOrganizationId);
        return Response.json(list(replaced ? { ...initial, files: [newer] } : initial));
      },
      [`GET ${api}/${initial.id}`]: url => {
        expect(url.searchParams.get("expectedAccountId")).toBe(reviewer.expectedAccountId);
        expect(url.searchParams.get("expectedOrganizationId")).toBe(reviewer.expectedOrganizationId);
        const after = url.searchParams.get("after");
        cursors.push(after);
        if (after) return Response.json(detail({ ...initial, files: [newer] }, [historical]));
        return replaced
          ? Response.json(detail({ ...initial, files: [newer] }, [newer, oldNowRemoved]))
          : Response.json({ ...detail(initial, [str]), nextAfter: str.id });
      },
    });
    const { user } = renderRoute(`${route}/${initial.id}`, { locale: "en" });
    const more = await screen.findByRole("button", { name: t.moreHistory });
    replaced = true;
    await user.click(more);
    await waitFor(() => expect(cursors).toEqual([null, str.id, null]));
    const heading = await screen.findByRole("heading", { name: t.history });
    const history = heading.parentElement!;
    expect(within(history).getAllByText(t.published)).toHaveLength(1);
    expect(within(history).getAllByText(text => text.startsWith(t.removedOn.split("{date}")[0]!))).toHaveLength(1);
    expect(within(history).getAllByRole("listitem")).toHaveLength(2);
  });

  it("creates under the selected commodity group, opens its stable detail and renames using the visible expectation", async () => {
    const calls: unknown[] = [];
    let product: typeof initial | null = null;
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${dictionary}`]: { body: choices },
      [`GET ${api}`]: () => Response.json(list(product)),
      [`POST ${api}`]: (_url, options) => {
        calls.push(JSON.parse(String(options?.body)));
        product = { ...initial, files: [] };
        return Response.json(product, { status: 201 });
      },
      [`GET ${api}/${initial.id}`]: () => Response.json(detail(product!, [])),
      [`POST ${api}/${initial.id}/rename`]: (_url, options) => {
        calls.push(JSON.parse(String(options?.body)));
        product = { ...product!, productLabel: "Synthetic renamed valve" };
        return Response.json(product);
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    const add = await screen.findByRole<HTMLButtonElement>("button", { name: en.technicalRequirementsAdmin.create });
    await waitFor(() => expect(add.disabled).toBe(false));
    await user.click(add);
    const editor = await screen.findByRole("dialog");
    await user.click(within(editor).getByRole("combobox", { name: en.technicalRequirementsAdmin.group }));
    await user.click(await screen.findByRole("option", { name: choices.items[0]!.name }));
    await user.type(
      within(editor).getByRole("textbox", { name: en.technicalRequirementsAdmin.productLabel }),
      initial.productLabel,
    );
    await user.click(within(editor).getByRole("button", { name: en.technicalRequirementsAdmin.save }));
    await user.click(await screen.findByRole("button", { name: en.technicalRequirementsAdmin.rename }));
    const rename = await screen.findByRole("dialog");
    const label = within(rename).getByRole("textbox", { name: en.technicalRequirementsAdmin.productLabel });
    await user.clear(label);
    await user.type(label, "Synthetic renamed valve");
    await user.click(within(rename).getByRole("button", { name: en.technicalRequirementsAdmin.save }));
    await screen.findByRole("link", { name: /Synthetic renamed valve/ });
    expect(calls).toEqual([
      { ...reviewer, commodityGroupId: initial.commodityGroupId, productLabel: initial.productLabel },
      { ...reviewer, expectedProductLabel: initial.productLabel, productLabel: "Synthetic renamed valve" },
    ]);
  });

  it("upload requires confirmation for the chosen PDF and binds replacement to the displayed live STR", async () => {
    let product = initial;
    const publication = { ...str, id: id(61) };
    const replaced = { ...str, removedAt: date };
    const bodies: FormData[] = [];
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${dictionary}`]: { body: choices },
      [`GET ${api}`]: () => Response.json(list(product)),
      [`GET ${api}/${initial.id}`]: () =>
        Response.json(detail(product, bodies.length ? [publication, replaced, historical] : [str, historical])),
      [`POST ${api}/${initial.id}/files/str/upload`]: (_url, options) => {
        bodies.push(options?.body as FormData);
        product = { ...initial, files: [publication] };
        return Response.json({ productId: initial.id, kind: "str", file: publication });
      },
    });
    const { user } = renderRoute(`${route}/${initial.id}`, { locale: "ru" });
    await user.click(await screen.findByRole("button", { name: "Заменить СТТ" }));
    const editor = await screen.findByRole("dialog");
    const submit = () =>
      within(editor).getByRole<HTMLButtonElement>("button", { name: ru.technicalRequirementsAdmin.publish });
    expect(submit().disabled).toBe(true);
    const filePicker = within(editor).getByLabelText(ru.technicalRequirementsAdmin.pdf);
    await user.upload(filePicker, new File(["%PDF-1.4\nsynthetic first"], "first.pdf", { type: "application/pdf" }));
    const agreement = within(editor).getByRole("checkbox", { name: ru.technicalRequirementsAdmin.prepared });
    await user.click(agreement);
    expect(submit().disabled).toBe(false);
    await user.upload(
      filePicker,
      new File(["%PDF-1.4\nsynthetic replacement"], "replacement.pdf", { type: "application/pdf" }),
    );
    expect(submit().disabled).toBe(true);
    await user.click(agreement);
    await user.click(submit());
    await screen.findByText(ru.technicalRequirementsAdmin.saved);
    expect(bodies).toHaveLength(1);
    const { file, ...fields } = Object.fromEntries(bodies[0]!.entries());
    expect(fields).toEqual({
      ...reviewer,
      expectedCurrentFileId: str.id,
      statement: preparedTechnicalRequirementsStatement,
    });
    expect((file as File).name).toBe("replacement.pdf");
    expect(screen.queryByRole("link", { name: /скачать/u })).toBeNull();
    expect(document.querySelector("iframe, embed, object, [download]")).toBeNull();
  });

  it("keeps stale retirement from updating its expected slots and confirms fresh retirement with history", async () => {
    let product = initial;
    const calls: unknown[] = [];
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${dictionary}`]: { body: choices },
      [`GET ${api}`]: () => Response.json(list(product)),
      [`GET ${api}/${initial.id}`]: () =>
        Response.json(
          detail(product, product.retiredAt ? [{ ...ktre, removedAt: date }, historical] : [str, historical]),
        ),
      [`POST ${api}/${initial.id}/retire`]: (_url, options) => {
        calls.push(JSON.parse(String(options?.body)));
        if (calls.length === 1) {
          product = { ...product, files: [str, ktre] };
          return Response.json({ code: "technical_requirements_changed" }, { status: 409 });
        }
        product = { ...product, retiredAt: date, files: [] };
        return Response.json(product);
      },
    });
    const { user } = renderRoute(`${route}/${initial.id}`, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.technicalRequirementsAdmin.retire }));
    let confirmation = await screen.findByRole("alertdialog");
    await user.click(within(confirmation).getByRole("button", { name: en.technicalRequirementsAdmin.retire }));
    await within(confirmation).findByText(en.technicalRequirementsAdmin.superseded);
    expect(
      within(confirmation).getByRole<HTMLButtonElement>("button", { name: en.technicalRequirementsAdmin.retire })
        .disabled,
    ).toBe(true);
    await user.click(within(confirmation).getByRole("button", { name: en.technicalRequirementsAdmin.refresh }));
    await user.click(await screen.findByRole("button", { name: en.technicalRequirementsAdmin.retire }));
    confirmation = await screen.findByRole("alertdialog");
    await user.click(within(confirmation).getByRole("button", { name: en.technicalRequirementsAdmin.retire }));
    await screen.findByText(en.technicalRequirementsAdmin.saved);
    expect(await screen.findByText(en.technicalRequirementsAdmin.history)).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText(/^Removed /u)).toHaveLength(2));
    expect(screen.queryByRole("button", { name: en.technicalRequirementsAdmin.retire })).toBeNull();
    expect(calls).toEqual(
      [null, ktre.id].map((expectedKtreFileId) => ({
        ...reviewer,
        expectedProductLabel: initial.productLabel,
        expectedStrFileId: str.id,
        expectedKtreFileId,
      })),
    );
  });

  it("attaches the first KTRE to an empty slot without expecting the neighboring STR", async () => {
    let product = initial;
    const bodies: FormData[] = [];
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${dictionary}`]: { body: choices },
      [`GET ${api}`]: () => Response.json(list(product)),
      [`GET ${api}/${initial.id}`]: () => Response.json(detail(product)),
      [`POST ${api}/${initial.id}/files/ktre/upload`]: (_url, options) => {
        bodies.push(options?.body as FormData);
        product = { ...initial, files: [str, ktre] };
        return Response.json({ productId: initial.id, kind: "ktre", file: ktre });
      },
    });
    const { user } = renderRoute(`${route}/${initial.id}`, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Upload KTRE" }));
    const editor = await screen.findByRole("dialog");
    await user.upload(
      within(editor).getByLabelText(en.technicalRequirementsAdmin.pdf),
      new File(["%PDF-1.4\nsynthetic KTRE"], "first.pdf", { type: "application/pdf" }),
    );
    await user.click(within(editor).getByRole("checkbox", { name: en.technicalRequirementsAdmin.prepared }));
    await user.click(within(editor).getByRole("button", { name: en.technicalRequirementsAdmin.publish }));
    await screen.findByRole("button", { name: "Replace KTRE" });
    expect(bodies.map((body) => body.get("expectedCurrentFileId"))).toEqual(["none"]);
    expect(screen.getByRole("button", { name: "Replace STR" })).toBeTruthy();
  });

  it("removes only the exact displayed STR and keeps its history with no raw document link", async () => {
    const writes: unknown[] = [];
    let product = initial;
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${dictionary}`]: { body: choices },
      [`GET ${api}`]: () => Response.json(list(product)),
      [`GET ${api}/${initial.id}`]: () =>
        Response.json(detail(product, [{ ...str, removedAt: writes.length ? date : null }])),
      [`POST ${api}/${initial.id}/files/str/remove`]: (_url, options) => {
        writes.push(JSON.parse(String(options?.body)));
        product = { ...product, files: [] };
        return Response.json({ productId: product.id, kind: "str", file: null });
      },
    });
    const { user } = renderRoute(`${route}/${initial.id}`, { locale: "kk" });
    await user.click(await screen.findByRole("button", { name: "СТТ жарияланымнан алу" }));
    const confirmation = await screen.findByRole("alertdialog");
    await user.click(within(confirmation).getByRole("button", { name: kk.technicalRequirementsAdmin.remove }));
    await screen.findByText(kk.technicalRequirementsAdmin.saved);
    expect(writes).toEqual([{ ...reviewer, expectedCurrentFileId: str.id }]);
    expect(await screen.findByText(/Жарияланымнан алынған күні: 18\.11\.2026/u)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "СТТ жарияланымнан алу" })).toBeNull();
  });

  it("conceals a fresh old office and action on focus; a returned reviewer must match the current cookie", async () => {
    let changed = false;
    let resolve!: (value: Response) => void;
    const replacement = new Promise<Response>((done) => {
      resolve = done;
    });
    const calls = stubApi({
      "GET /api/auth/me": () => (changed ? replacement : Response.json(session)),
      [`GET ${dictionary}`]: { body: choices },
      [`GET ${api}`]: { body: list(initial) },
      [`GET ${api}/${initial.id}`]: { body: detail(initial) },
    });
    const { user } = renderRoute(`${route}/${initial.id}`, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.technicalRequirementsAdmin.rename }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    changed = true;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText(initial.productLabel)).toBeNull();
    await act(async () => resolve(Response.json({ ...session, user: { ...session.user, id: id(21) } })));
    await screen.findByText(en.technicalRequirementsAdmin.superseded);
    expect(screen.queryByText(initial.productLabel)).toBeNull();
    expect(calls.mock.calls.every(([, options]) => options?.method !== "POST")).toBe(true);
  });

  it.each([
    ["manufacturer", "manufacturer", "/manufacturer/overview"],
    ["administrator", "imbc", "/admin/overview"],
    ["director", "imbc", "/dashboard"],
  ] as const)("does not read expert-only document history when %s opens the editor URL", async (role, organizationType, homePath) => {
    const manufacturer: Me = {
      ...session,
      user: { ...session.user, role, organizationType },
      homePath,
    };
    const calls = stubApi({ "GET /api/auth/me": { body: manufacturer } });
    const { router } = renderRoute(`${route}/${initial.id}`, { locale: "en" });
    await waitFor(() => expect(router.state.location.pathname).toBe(homePath));
    expect(screen.queryByRole("link", { name: en.technicalRequirementsAdmin.title })).toBeNull();
    expect(calls.mock.calls.some(([url]) => String(url).includes(api))).toBe(false);
  });

  it("C-46: shows a neutral loading state for the commodity group until the dictionary answers, then its name", async () => {
    const t = ru.technicalRequirementsAdmin;
    let release!: () => void;
    const answered = new Promise<void>((resolve) => (release = resolve));
    stubApi({
      "GET /api/auth/me": { body: { ...session, user: { ...session.user, locale: "ru" } } },
      [`GET ${dictionary}`]: async () => {
        await answered;
        return Response.json(choices);
      },
      [`GET ${api}`]: () => Response.json(list(initial)),
      [`GET ${api}/${initial.id}`]: () => Response.json(detail(initial, [str])),
    });
    renderRoute(`${route}/${initial.id}`, { locale: "ru" });
    await waitFor(() => expect(document.querySelectorAll("[data-group-loading]").length).toBeGreaterThan(0), { timeout: 5000 });
    expect(screen.queryByText(t.unknownGroup)).toBeNull();
    expect(screen.getAllByText(t.groupLoading).length).toBeGreaterThan(0);
    release();
    await waitFor(() => expect(document.querySelector("[data-group-loading]")).toBeNull());
    expect(screen.getAllByText("Synthetic commodity group").length).toBeGreaterThan(0);
    expect(screen.queryByText(t.unknownGroup)).toBeNull();
  }, 15000);
});
