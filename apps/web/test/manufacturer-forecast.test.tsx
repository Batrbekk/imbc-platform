import { focusManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { FORECAST_BOOK_COLUMNS } from "@/features/forecast/book-columns";

import { problem, stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { renderRoute } from "./support/render";

const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const session: Me = {
  user: {
    id: uuid(1),
    role: "manufacturer",
    email: "manufacturer@forecast.local",
    organizationId: uuid(2),
    organizationType: "manufacturer",
    fullName: null,
    locale: "en",
  },
  gates: { mfa: true, responsibility: true },
  homePath: "/profile",
};
const scope = { expectedAccountId: uuid(1), expectedOrganizationId: uuid(2) };
const edition = { id: uuid(3), horizonEndYear: 2031 };
const item = {
  id: uuid(4),
  description: "Synthetic export pump",
  tnVedCode: "0012345678",
  kpvedCode: "20.15",
  kpvedName: "Pump components",
  totalQuantity: "123456789012345678.0001",
  commodity: { id: uuid(5), name: "Synthetic category" },
  subcommodity: { id: uuid(6), name: "Synthetic subcategory" },
  unit: { id: uuid(7), name: "Unit pieces" },
  hasApprovedManufacturerClassification: true,
};
const route = "/manufacturer/forecast";
const forecast = "/api/v1/forecast";
const nda = "/api/v1/nda/current";
const label = en.manufacturerForecast;
const setFocused = () =>
  act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
const agreement = (version: number, accepted = false) => ({
  nda: { version, body: `Synthetic legal version ${version}.\nRead this text: <a>example</a>` },
  accepted,
  profileLinked: accepted,
  acceptedAt: accepted ? "2026-11-18T00:00:00.000Z" : null,
});
const published = {
  edition: { ...edition, publishedAt: "2026-11-25T09:00:00Z" },
  items: [{ ...item, groups: [], sourceGroup: null }],
  total: 1,
  offset: 0,
  limit: 10,
};
const seenScope = (url: URL) =>
  Object.fromEntries([...url.searchParams].filter(([name]) => name.startsWith("expected")));
const director: Me = {
  ...session,
  user: { ...session.user, id: uuid(60), role: "director", organizationType: "imbc", email: "director@forecast.local" },
  homePath: "/dashboard",
};
const directorRoute = "/imbc/forecast";
const directorForecast = "/api/v1/imbc/forecast";

afterEach(() => focusManager.setFocused(undefined));

describe("read-only director forecast", () => {
  it("requests the full sorted selection and opens a published line with distinct source and classified groups", async () => {
    const requests: URL[] = [];
    const data = {
      ...item,
      sourceGroup: "Original workbook group",
      groups: [{ id: uuid(71), name: "Approved IMBC group" }],
    };
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${forecast}`]: (url) => {
        requests.push(url);
        return Response.json({
          edition: { ...edition, publishedAt: "2026-11-25T09:00:00Z" },
          items: [data],
          total: 63,
          offset: Number(url.searchParams.get("offset") || 0),
          limit: 10,
        });
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await screen.findByText(item.description);
    expect(document.querySelector('[data-screen="MFR-FORECAST"] .forecast-table')).toBeTruthy();
    await user.click(screen.getByRole("button", { name: item.subcommodity.name }));
    const panel = await screen.findByRole("dialog");
    expect(panel.textContent).toContain(data.sourceGroup);
    expect(panel.textContent).toContain(data.groups[0]!.name);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /total through 2031/i }));
    await waitFor(() => expect(requests.some((q) => q.searchParams.get("sort") === "quantity")).toBe(true));
    await user.click(screen.getByRole("button", { name: en.portal.ui.nextPage }));
    await waitFor(() => expect(requests.at(-1)?.searchParams.get("offset")).toBe("10"));
    expect(requests.at(-1)?.searchParams.get("editionId")).toBe(edition.id);
  });
  it("a non-default sort shows the one toolbar «Reset», which returns the file order; the classification block labels every field", async () => {
    const requests: URL[] = [];
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${forecast}`]: (url) => {
        requests.push(url);
        return Response.json(published);
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await screen.findByText(item.description);
    const toolbar = document.querySelector<HTMLElement>("#forecast-filters .list-toolbar")!;
    const slot = toolbar.querySelector(".filter-reset-slot")!;
    // Room for «Reset» is reserved before it is needed (the toolbar does not jump).
    expect(slot.getAttribute("data-reset-visible")).toBe("false");
    expect(toolbar.querySelector(".list-toolbar-end #forecast-order")).toBeNull();
    await user.click(screen.getByRole("button", { name: /total through 2031/i }));
    await waitFor(() => expect(requests.at(-1)?.searchParams.get("sort")).toBe("quantity"));
    expect(slot.getAttribute("data-reset-visible")).toBe("true");
    expect(screen.getByRole("columnheader", {name:/total through 2031/i}).getAttribute("aria-sort")).not.toBe("none");
    await user.click(within(toolbar).getByRole("button", { name: en.portal.ui.reset }));
    await waitFor(() => expect(requests.at(-1)?.searchParams.get("sort")).toBe("row"));
    expect(requests.at(-1)?.searchParams.get("direction")).toBe("asc");
    expect(slot.getAttribute("data-reset-visible")).toBe("false");
    // «IMBC classification and code prefixes»: a visible label on each of the four controls, one hint line, examples.
    const block = document.querySelector<HTMLElement>(".forecast-detail-filters")!;
    expect(within(block).getByText(en.forecastGrid.advancedHint)).toBeTruthy();
    const labels = [...block.querySelectorAll("[data-form-grid] label")].map((node) => node.textContent);
    expect(labels).toEqual([en.forecastGrid.classified, label.type, label.tnVedPrefix, label.kpvedPrefix]);
    for (const node of block.querySelectorAll<HTMLLabelElement>("[data-form-grid] label"))
      expect(document.getElementById(node.htmlFor)).toBeTruthy();
    expect((block.querySelector('input[name="tnVedPrefix"]') as HTMLInputElement).placeholder).toBe(en.forecastGrid.tnVedPlaceholder);
    expect(block.querySelector("[data-form-grid]")?.getAttribute("data-form-grid")).toBe("4");
  });

  it("selects more than one source group and requests the published values for that group and account only", async () => {
    const calls: URL[] = [];
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${forecast}`]: (u) => {
        calls.push(u);
        return Response.json(published);
      },
      [`GET ${forecast}/workspace-values`]: (u) => {
        calls.push(u);
        return Response.json({ items: ["Alpha", "Beta"], total: 2, offset: 0, limit: 30 });
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await screen.findByRole("table");
    await user.click(screen.getByRole("button", { name: en.forecastGrid.declared }));
    await user.click(await screen.findByRole("checkbox", { name: "Alpha" }));
    await user.click(screen.getByRole("checkbox", { name: "Beta" }));
    await user.click(screen.getByRole("button", { name: en.portal.ui.done }));
    await waitFor(() =>
      expect(calls.some((u) => JSON.stringify(u.searchParams.getAll("sourceGroups")) === '["Alpha","Beta"]')).toBe(
        true,
      ),
    );
    expect(
      calls
        .filter((u) => u.pathname.endsWith("/workspace-values"))
        .every(
          (u) =>
            u.searchParams.get("editionId") === edition.id &&
            u.searchParams.get("expectedAccountId") === scope.expectedAccountId,
        ),
    ).toBe(true);
  });
  it("uses the scoped director endpoints for published rows and choices without an NDA prompt or edits", async () => {
    const requests: URL[] = [];
    const api = stubApi({
      "GET /api/auth/me": { body: director },
      [`GET ${directorForecast}`]: (url) => {
        requests.push(url);
        return Response.json(published);
      },
      [`GET ${directorForecast}/options`]: (url) => {
        requests.push(url);
        return Response.json({ items: [item.commodity], nextCursor: null });
      },
    });
    const { user } = renderRoute(directorRoute, { locale: "en" });
    const table = await screen.findByRole("table", { name: label.title });
    expect(table.closest("section")?.classList.contains("print:hidden")).toBe(true);
    expect(screen.getByText(item.description)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: label.commodity }));
    await waitFor(() => expect(requests.some((url) => url.pathname.endsWith("/options"))).toBe(true));
    expect(requests.at(-1)?.searchParams.get("editionId")).toBe(edition.id);
    expect(requests.every((url) => seenScope(url).expectedAccountId === director.user.id)).toBe(true);
    expect(requests.every((url) => seenScope(url).expectedOrganizationId === director.user.organizationId)).toBe(true);
    expect(screen.queryByRole("checkbox", { name: label.ndaCheck })).toBeNull();
    expect(screen.queryByRole("link", { name: en.forecastAdmin.title })).toBeNull();
    expect(api.mock.calls.some(([url, options]) => String(url).endsWith(nda) || options?.method === "POST")).toBe(
      false,
    );
  });

  it("hides the reviewed forecast during session recheck and after an IMBC account changes role", async () => {
    let rechecking = false;
    let complete!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      complete = resolve;
    });
    stubApi({
      "GET /api/auth/me": () => (rechecking ? pending : Response.json(director)),
      [`GET ${directorForecast}`]: { body: published },
    });
    const { router } = renderRoute(directorRoute, { locale: "en" });
    await screen.findByText(item.description);
    rechecking = true;
    await setFocused();
    await waitFor(() => expect(screen.queryByText(item.description)).toBeNull());
    await act(async () =>
      complete(
        Response.json({
          ...director,
          user: { ...director.user, role: "operator", organizationType: "operator", organizationId: uuid(64) },
        }),
      ),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/dashboard"));
    expect(screen.queryByText(item.description)).toBeNull();
  });

  it("keeps a persisted policy refusal stable until the director explicitly retries", async () => {
    let allowed = false;
    const api = stubApi({
      "GET /api/auth/me": { body: director },
      [`GET ${directorForecast}`]: () =>
        allowed ? Response.json(published) : Response.json({ code: "forbidden" }, { status: 403 }),
    });
    const { user } = renderRoute(directorRoute, { locale: "en" });
    await screen.findByText(label.forbidden);
    const reads = () => api.mock.calls.filter(([url]) => String(url).startsWith(`${directorForecast}?`)).length;
    const meReads = () => api.mock.calls.filter(([url]) => String(url) === "/api/auth/me").length;
    expect(reads()).toBe(1);
    const checked = meReads();
    await setFocused();
    await waitFor(() => expect(meReads()).toBeGreaterThan(checked));
    await screen.findByText(label.forbidden);
    expect(reads()).toBe(1);
    expect(screen.queryByRole("table")).toBeNull();
    allowed = true;
    await user.click(screen.getByRole("button", { name: en.portal.shell.language }));
    await user.click(await screen.findByRole("button", { name: /^Русский/ }));
    await screen.findByText(ru.manufacturerForecast.forbidden);
    expect(reads()).toBe(1);
    expect(screen.queryByRole("table")).toBeNull();
    await user.click(screen.getByRole("button", { name: ru.manufacturerForecast.retry }));
    await screen.findByText(item.description);
    expect(reads()).toBe(2);
  });

  it("blocks rows and list refetch when the filters endpoint revokes director authority", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: director },
      [`GET ${directorForecast}`]: { body: published },
      [`GET ${directorForecast}/options`]: problem(403, "forbidden"),
    });
    const { user } = renderRoute(directorRoute, { locale: "en" });
    await screen.findByText(item.description);
    await user.click(screen.getByRole("button", { name: label.commodity }));
    await screen.findByText(label.forbidden);
    expect(screen.queryByText(item.description)).toBeNull();
    expect(api.mock.calls.filter(([url]) => String(url).startsWith(`${directorForecast}?`))).toHaveLength(1);
  });

  it("offers the session retry when a transient identity outage hides the forecast", async () => {
    let unavailable = false;
    stubApi({
      "GET /api/auth/me": () =>
        unavailable ? Response.json({ code: "unavailable" }, { status: 503 }) : Response.json(director),
      [`GET ${directorForecast}`]: { body: published },
    });
    const { user } = renderRoute(directorRoute, { locale: "en" });
    await screen.findByText(item.description);
    unavailable = true;
    await setFocused();
    await screen.findByText(en.auth.connectionError);
    expect(screen.queryByText(item.description)).toBeNull();
    expect(screen.queryByText(label.forbidden)).toBeNull();
    unavailable = false;
    await user.click(screen.getByRole("button", { name: en.auth.retry }));
    await screen.findByText(item.description);
  });

  it.each(["expert", "administrator"] as const)("shows the published-only forecast for IMBC %s", async (role) => {
    const user = { ...director.user, id: uuid(62), role, email: `${role}@forecast.local` };
    const requests: URL[] = [];
    const api = stubApi({
      "GET /api/auth/me": { body: { ...director, user } },
      [`GET ${directorForecast}`]: (url) => {
        requests.push(url);
        return Response.json(published);
      },
    });
    renderRoute(directorRoute, { locale: "en" });
    await screen.findByRole("table", { name: label.title });
    expect(seenScope(requests[0]!)).toEqual({
      expectedAccountId: user.id,
      expectedOrganizationId: user.organizationId,
    });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(api.mock.calls.some(([url, options]) => String(url).endsWith(nda) || options?.method === "POST")).toBe(
      false,
    );
  });
});

describe("manufacturer forecast workspace", () => {
  it("does not ask for NDA again, preserves full quantity and leading zeros, and clears search filters", async () => {
    const requests: URL[] = [];
    const api = stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${forecast}`]: (url) => {
        requests.push(url);
        return Response.json(url.searchParams.has("q") ? { ...published, items: [], total: 0 } : published);
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    const table = await screen.findByRole("table", { name: label.title });
    expect(table.closest("section")?.classList.contains("print:hidden")).toBe(true);
    expect(screen.getByText(item.tnVedCode)).toBeTruthy();
    expect(screen.getByText("123,456,789,012,345,678.0001")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(api.mock.calls.some(([url]) => String(url).includes(nda))).toBe(false);
    expect(api.mock.calls.some(([url]) => String(url).includes("/options"))).toBe(false);

    await user.type(screen.getByLabelText(en.forecastGrid.search), " nothing matches ");
    await user.click(screen.getByRole("button", { name: en.forecastGrid.more }));
    await user.click(screen.getByText(en.forecastGrid.advanced));
    await user.type(screen.getByLabelText(label.tnVedPrefix), "001");
    await user.click(screen.getByRole("button", { name: label.apply }));
    await screen.findByText(en.forecastGrid.empty);
    expect(requests.at(-1)?.searchParams.get("q")).toBe("nothing matches");
    expect(requests.at(-1)?.searchParams.get("tnVedPrefix")).toBe("001");
    expect(seenScope(requests.at(-1)!)).toEqual(scope);
    await user.click(screen.getByRole("button", { name: en.portal.ui.reset }));
    await screen.findByRole("table", { name: label.title });
    expect((screen.getByLabelText(label.tnVedPrefix) as HTMLInputElement).value).toBe("");
    expect(requests.at(-1)?.searchParams.has("q")).toBe(false);
  });

  it("never opens rows after the displayed NDA expires, until the manufacturer ticks the new agreement", async () => {
    let version = 43;
    let accepted = false;
    const readScopes: Record<string, string>[] = [];
    const writes: unknown[] = [];
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${forecast}`]: () =>
        accepted ? Response.json(published) : Response.json({ code: "nda_acceptance_required" }, { status: 403 }),
      [`GET ${nda}`]: (url) => {
        readScopes.push(seenScope(url));
        return Response.json(agreement(version));
      },
      [`POST ${nda}`]: (_url, init) => {
        writes.push(JSON.parse(String(init?.body)));
        if (version === 43) {
          version = 44;
          return Response.json({ code: "nda_version_changed" }, { status: 409 });
        }
        accepted = true;
        return Response.json(agreement(version, true));
      },
    });
    const { user } = renderRoute(route, { locale: "kk" });
    const messages = kk.manufacturerForecast;
    const tick = () => screen.getByRole("checkbox", { name: messages.ndaCheck });
    const accept = () => screen.getByRole("button", { name: messages.accept }) as HTMLButtonElement;
    // MFR-FORECAST: the page keeps the prototype card; the agreement opens in a side panel.
    await user.click(await screen.findByRole("button", { name: kk.manufacturerNda.open }));
    expect((await screen.findByText(/Synthetic legal version 43/)).querySelector("a")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(accept().disabled).toBe(true);
    await user.click(tick());
    await user.click(accept());
    await screen.findByText(messages.ndaChanged);
    await screen.findByText(/Synthetic legal version 44/);
    expect((tick() as HTMLInputElement).checked).toBe(false);
    expect(accept().disabled).toBe(true);
    expect(screen.queryByRole("table")).toBeNull();
    await user.click(tick());
    await user.click(accept());
    await screen.findByRole("table", { name: messages.title });
    expect(readScopes).toEqual([scope, scope]);
    expect(writes).toEqual([43, 44].map((versionNumber) => ({ ...scope, versionNumber, accepted: true })));
  });

  it("removes protected rows when the browser's account changes and binds reads for the next account", async () => {
    let switched = false;
    const currentScopes: Record<string, string>[] = [];
    const newSession = { ...session, user: { ...session.user, id: uuid(11), organizationId: uuid(12) } };
    stubApi({
      "GET /api/auth/me": () => Response.json(switched ? newSession : session),
      [`GET ${forecast}`]: (url) => {
        currentScopes.push(seenScope(url));
        if (!switched) return Response.json(published);
        return url.searchParams.get("expectedAccountId") === newSession.user.id
          ? Response.json({ code: "profile_verification_required" }, { status: 403 })
          : Response.json({ code: "forecast_account_changed" }, { status: 409 });
      },
    });
    renderRoute(route, { locale: "ru" });
    await screen.findByText(item.description);
    switched = true;
    await setFocused();
    await screen.findByText(ru.manufacturerForecast.verification);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(item.description)).toBeNull();
    expect(currentScopes).toContainEqual(scope);
    expect(currentScopes).toContainEqual({ expectedAccountId: uuid(11), expectedOrganizationId: uuid(12) });
  });

  it("requests only the expanded edition's filter and applies a selected authorized value", async () => {
    const requests: URL[] = [];
    const optionRequests: URL[] = [];
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${forecast}`]: (url) => {
        requests.push(url);
        return Response.json(published);
      },
      [`GET ${forecast}/options`]: (url) => {
        optionRequests.push(url);
        return Response.json({ items: [item.commodity], nextCursor: null });
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await screen.findByRole("table");
    await user.click(screen.getByRole("button", { name: label.commodity }));
    await user.click(await screen.findByRole("checkbox", { name: item.commodity.name }));
    await user.click(screen.getByRole("button", { name: en.portal.ui.done }));
    await waitFor(() => expect(requests.at(-1)?.searchParams.get("commodityIds")).toBe(item.commodity.id));
    expect(optionRequests).toHaveLength(1);
    expect(Object.fromEntries(optionRequests[0]!.searchParams)).toMatchObject({
      ...scope,
      editionId: edition.id,
      dimension: "commodity",
      locale: "en",
    });
  });
});

// Решение IMBC 01.12.2026: FPAL приходит только сотрудникам IMBC (сервер, GEN-08); подкатегория книги — текст.
describe("approved 2026-12-01 forecast book", () => {
  const bookItem = {
    ...item,
    subcommodity: { id: null, name: "Synthetic ball valve" },
    sourceGroup: "A",
    groups: [],
    tnVedName: "Synthetic TN VED name",
  };
  it("shows the IMBC staff FPAL code and the reference TN VED name; filters the subcategory by its text", async () => {
    const calls: URL[] = [];
    stubApi({
      "GET /api/auth/me": { body: director },
      [`GET ${directorForecast}`]: (u) => {
        calls.push(u);
        return Response.json({ ...published, items: [{ ...bookItem, fpalCode: "FP-SYN-1" }] });
      },
      [`GET ${directorForecast}/workspace-values`]: (u) => {
        calls.push(u);
        return Response.json({ items: ["Synthetic ball valve"], total: 1, offset: 0, limit: 30 });
      },
    });
    const { user } = renderRoute(directorRoute, { locale: "en" });
    await screen.findByText(item.description);
    // P1-№3: the compact staff table shows FPAL in the codes column.
    expect(document.querySelector('.forecast-table td[data-column="Codes"]')?.textContent).toContain("FPAL FP-SYN-1");
    await user.click(screen.getByRole("button", { name: "Synthetic ball valve" }));
    const panel = await screen.findByRole("dialog");
    expect(panel.textContent).toContain("FP-SYN-1");
    expect(panel.textContent).toContain("Synthetic TN VED name");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: en.forecastGrid.more }));
    await user.click(screen.getByRole("button", { name: label.subcommodity }));
    await user.click(await screen.findByRole("checkbox", { name: "Synthetic ball valve" }));
    await user.click(screen.getByRole("button", { name: en.portal.ui.done }));
    await waitFor(() =>
      expect(calls.some((u) => u.searchParams.getAll("subcommodityNames").join() === "Synthetic ball valve")).toBe(true),
    );
    expect(calls.find((u) => u.pathname.endsWith("/workspace-values"))?.searchParams.get("dimension")).toBe("subcommodity");
    expect(calls.some((u) => u.pathname.endsWith("/options"))).toBe(false);
  });
  it("shows no FPAL to a manufacturer: the server sends no such key", async () => {
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${forecast}`]: () => Response.json({ ...published, items: [bookItem] }),
    });
    const { user } = renderRoute(route, { locale: "en" });
    await screen.findByText(item.description);
    expect(screen.queryByText(/FPAL/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Synthetic ball valve" }));
    const panel = await screen.findByRole("dialog");
    expect(panel.textContent).not.toContain(en.forecastGrid.FPAL_code);
  });
});

it("IMBC-08: download uses the table's multi-value filters and edition, from every page; a rejected download can be retried", async () => {
  const seen: URL[] = [];
  stubApi({
    "GET /api/auth/me": {body: {...session, portalForecastDocuments: true}},
    [`GET ${forecast}`]: u => Response.json({...published, total: 22, offset: Number(u.searchParams.get("offset") || 0)}),
    [`GET ${forecast}/workspace-values`]: {body:{items:["Alpha","Beta"], total:2, offset:0, limit:30}},
    [`GET ${forecast}/commodity-documents`]: {body:{versionId:edition.id,releaseId:uuid(87),items:[]}},
    [`GET ${forecast}/selection.pdf`]: u => {seen.push(u); return Response.json({code:"edition_changed"}, {status:409});},
  });
  const {user} = renderRoute(route, {locale:"en"});
  await user.click(await screen.findByRole("button", {name:en.forecastGrid.declared}));
  await user.click(await screen.findByRole("checkbox", {name:"Alpha"}));
  await user.click(screen.getByRole("checkbox", {name:"Beta"}));
  await user.click(screen.getByRole("button", {name:en.portal.ui.done}));
  await user.click(screen.getByRole("button", {name:en.portal.ui.nextPage}));
  await user.click(screen.getByRole("button", {name:en.portalForecastEditions.byCommodity}));
  const button = await screen.findByRole("button", {name:en.portalForecastEditions.downloadSelection});
  await user.click(button);
  await screen.findByText(en.portalForecastEditions.downloadSelectionFailed);
  const params = seen[0]!.searchParams;
  expect(params.getAll("sourceGroups")).toEqual(["Alpha","Beta"]);
  expect(seenScope(seen[0]!)).toEqual(scope);
  expect(params.get("editionId")).toBe(edition.id);
  expect(params.has("offset") || params.has("size")).toBe(false);
  await user.click(button);
  expect(seen).toHaveLength(2);
});

it("IMBC-08: an empty forecast selection cannot be downloaded", async () => {
  const calls = stubApi({
    "GET /api/auth/me": {body:{...session,portalForecastDocuments:true}},
    [`GET ${forecast}`]: {body:{...published,items:[],total:0}},
    [`GET ${forecast}/commodity-documents`]: {body:{versionId:edition.id,releaseId:uuid(87),items:[]}},
  });
  const {user} = renderRoute(route, {locale:"en"});
  await user.click(await screen.findByRole("button", {name:en.portalForecastEditions.byCommodity}));
  const button = await screen.findByRole<HTMLButtonElement>("button", {name:en.portalForecastEditions.downloadSelection});
  expect(button.disabled).toBe(true);
  await user.click(button);
  expect(calls.mock.calls.some(([url]) => String(url).includes("/selection.pdf"))).toBe(false);
});

it('FC-06: a published commodity row opens its own scoped page reader; denied pixels are never replaced with a download',async()=>{
 const release=uuid(87), commodity=item.commodity.id;
 const calls=stubApi({'GET /api/auth/me':{body:{...session,portalForecastDocuments:true}},['GET '+forecast]:{body:published},['GET '+forecast+'/commodity-documents']:{body:{versionId:edition.id,releaseId:release,items:[{commodityId:commodity,label:item.commodity.name,available:true}]}},['POST '+forecast+'/commodity-documents/'+release+'/'+commodity+'/page']:(_url,init)=>{expect(new Headers(init?.headers).get('x-imbc-forecast-account')).toBe(scope.expectedAccountId);expect(JSON.parse(String(init?.body))).toMatchObject({...scope,page:1,zoom:'fit'});return Response.json({code:'nda_required'},{status:403});}});
 const {user}=renderRoute(route,{locale:'en'});await user.click(await screen.findByRole('button',{name:item.subcommodity.name}));const pane=await screen.findByRole('dialog',{name:item.commodity.name});await waitFor(()=>expect(pane.querySelector('[role="alert"]')?.textContent).toMatch(/Data unavailable/));expect(pane.querySelector('canvas,a[href]')).toBeNull();expect(calls.mock.calls.some(([u])=>String(u).endsWith('/'+release+'/'+commodity+'/page'))).toBe(true);
});

it('P2-20: «Действия» is a visible heading, the total sits with its numbers, and a missing PDF is known before the click',async()=>{
 const release=uuid(88);
 stubApi({'GET /api/auth/me':{body:{...session,portalForecastDocuments:true}},['GET '+forecast]:{body:published},['GET '+forecast+'/commodity-documents']:{body:{versionId:edition.id,releaseId:release,items:[{commodityId:item.commodity.id,label:item.commodity.name,available:false}]}}});
 const {user}=renderRoute(route,{locale:'en'});
 const table=await screen.findByRole('table');
 const headers=within(table).getAllByRole('columnheader');
 expect(headers.at(-1)!.textContent).toBe(en.portal.ui.rowActions.heading);
 expect(headers.at(-1)!.className).toContain('row-actions-cell');
 expect(headers.find(h=>h.getAttribute('data-column')==='Total_Estimated_until_2031')).toBeTruthy();
 await user.click(within(table).getByRole('button',{name:item.subcommodity.name}));
 // Without a PDF the name opens the item's details, not an empty viewer.
 const details=await screen.findByRole('dialog',{name:en.forecastGrid.details});
 expect(within(details).queryByText(en.portalForecastEditions.missing)).toBeNull();
 await user.keyboard('{Escape}');
 await user.click(table.querySelector<HTMLButtonElement>('[data-fa="forecast-menu"]')!);
 const pdf=await screen.findByRole('menuitem',{name:new RegExp(en.portalForecastEditions.viewPdf)});
 expect(pdf.hasAttribute('disabled')).toBe(true);
 expect(pdf.textContent).toContain(en.portalForecastEditions.missing);
});

// Решение IMBC 04.12.2026 (Инкар Изембай): the table shows every column of the approved book, in the book's order, from
// one list (book-columns.ts). FPAL stays with IMBC staff (решение IMBC 01.12.2026, the server sends it only to them).
describe("every column of the approved book", () => {
  const book = [
    "Commodity_group",
    "KPVED_code",
    "KPVED_name",
    "TNVED_code",
    "FPAL_code",
    "Commodity_name",
    "Sub_commodity_name",
    "Full_Description",
    "Unit_of_Measure",
    "Total_Estimated_until_2031",
  ];
  const line = {
    ...item,
    subcommodity: { id: null, name: "Synthetic ball valve" },
    sourceGroup: "A",
    groups: [],
    description: "Synthetic long description ".repeat(12).trim(),
  };
  it("lists the book's columns in its order", () => {
    expect(FORECAST_BOOK_COLUMNS.map((c) => c.key)).toEqual(book);
    expect(FORECAST_BOOK_COLUMNS.filter((c) => c.staffOnly).map((c) => c.key)).toEqual(["FPAL_code"]);
  });
  // P1-№3 (дизайнер, 06.12.2026): SME, ГД и Администратор видят компактные шесть столбцов; все поля книги — в карточке.
  it("gives IMBC staff the compact six columns, sorts by the server's columns and keeps every book field in the item panel", async () => {
    const calls: URL[] = [];
    stubApi({
      "GET /api/auth/me": { body: director },
      [`GET ${directorForecast}`]: (u) => {
        calls.push(u);
        return Response.json({ ...published, items: [{ ...line, fpalCode: "FP-SYN-2" }] });
      },
    });
    const { user } = renderRoute(directorRoute, { locale: "en" });
    const table = await screen.findByRole("table");
    const compact = ["Commodity_group", "Sub_commodity_name", "Full_Description", "Codes", "Total_Estimated_until_2031"];
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((h) => h.getAttribute("data-column"))).toEqual([...compact, null]);
    expect(headers.map((h) => h.textContent)).toEqual([
      en.forecastGrid.groupHeading,
      en.forecastGrid.Sub_commodity_name,
      en.forecastGrid.Full_Description,
      en.forecastGrid.codesHeading,
      "Total through 2031",
      en.portal.ui.rowActions.heading,
    ]);
    expect(headers[0]!.className).toContain("forecast-pin-start");
    expect(headers.filter((h) => within(h).queryByRole("button")).length).toBe(5);
    const cells = within(table).getAllByRole("cell");
    expect(cells.map((c) => c.getAttribute("data-column"))).toEqual([...compact, null]);
    const text = (key: string) => cells[compact.indexOf(key)]!.textContent;
    expect(text("Commodity_group")).toBe("A");
    expect(text("Sub_commodity_name")).toBe("Synthetic ball valve" + item.commodity.name);
    expect(text("Codes")).toBe(item.kpvedCode + item.tnVedCode + "FPAL FP-SYN-2");
    expect(text("Total_Estimated_until_2031")).toContain(item.unit.name);
    expect(cells[compact.indexOf("Total_Estimated_until_2031")]!.getAttribute("data-align")).toBe("number");
    const description = cells[compact.indexOf("Full_Description")]!.querySelector(".forecast-clamp");
    expect(description?.getAttribute("title")).toBe(line.description);
    await user.click(within(table).getByRole("button", { name: new RegExp(en.forecastGrid.codesHeading.replace("/", "\\/"), "i") }));
    await waitFor(() => expect(calls.at(-1)?.searchParams.get("sort")).toBe("kpved"));
    await user.click(within(table).getByRole("button", { name: "Synthetic ball valve" }));
    const panel = await screen.findByRole("dialog");
    expect([...panel.querySelectorAll("[data-column]")].map((x) => x.getAttribute("data-column"))).toEqual(book);
    expect(panel.textContent).toContain(line.description);
  });
  it("gives a manufacturer six columns with units beside the total, without FPAL", async () => {
    stubApi({
      "GET /api/auth/me": { body: session },
      [`GET ${forecast}`]: () => Response.json({ ...published, items: [line] }),
    });
    renderRoute(route, { locale: "ru" });
    const table = await screen.findByRole("table");
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((h) => h.getAttribute("data-column"))).toEqual(["Commodity_group","Sub_commodity_name","Full_Description","Codes","Total_Estimated_until_2031",null]);
    expect(table.querySelector('td[data-column="Total_Estimated_until_2031"]')?.textContent).toContain(line.unit.name);
    expect(table.querySelector('[data-column="FPAL_code"]')).toBeNull();
  });
  it("shows every book field on a phone card and in its panel, FPAL to IMBC staff only", async () => {
    mockSmallScreen(true);
    stubApi({
      "GET /api/auth/me": { body: director },
      [`GET ${directorForecast}`]: () => Response.json({ ...published, items: [{ ...line, fpalCode: "FP-SYN-3" }] }),
    });
    const { user } = renderRoute(directorRoute, { locale: "kk" });
    const card = (await screen.findByRole("heading", { name: "Synthetic ball valve" })).closest("li")!;
    // The subcategory and category are the card's heading; the other eight fields are listed under it.
    expect([...card.querySelectorAll("dl [data-column]")].map((x) => x.getAttribute("data-column"))).toEqual(
      book.filter((k) => k !== "Commodity_name" && k !== "Sub_commodity_name"),
    );
    expect(card.textContent).toContain(item.commodity.name);
    expect(card.textContent).toContain(kk.forecastGrid.FPAL_code);
    await user.click(within(card).getByRole("button", { name: "Synthetic ball valve" }));
    const panel = await screen.findByRole("dialog");
    expect([...panel.querySelectorAll("[data-column]")].map((x) => x.getAttribute("data-column"))).toEqual(book);
  });
});

it("IMBC Comments!B9: filters, columns and the PDF list use the approved workbook terms in kk, ru and en", () => {
  // The customer’s Excel names supersede the prototype labels for the same underlying fields.
  for (const m of [en, kk, ru]) {
    expect(m.forecastGrid.declared).toBe(m.forecastGrid.Commodity_group);
    expect(m.manufacturerForecast.commodity).toBe(m.forecastGrid.Commodity_name);
    expect(m.manufacturerForecast.subcommodity).toBe(m.forecastGrid.Sub_commodity_name);
    expect(m.portalForecastEditions.commodity).toBe(m.forecastGrid.Commodity_name);
  }
  expect([ru.forecastGrid.declared, ru.manufacturerForecast.commodity, ru.manufacturerForecast.subcommodity]).toEqual(["Товарная группа", "Товарная категория", "Товарная подкатегория"]);
  expect([kk.forecastGrid.declared, kk.manufacturerForecast.commodity, kk.manufacturerForecast.subcommodity]).toEqual(["Тауар тобы", "Тауар санаты", "Тауар ішкі санаты"]);
  expect([en.forecastGrid.declared, en.forecastGrid.groupHeading, en.manufacturerForecast.commodity, en.manufacturerForecast.subcommodity]).toEqual(["Commodity group", "Group", "Commodity category", "Commodity subcategory"]);
});
