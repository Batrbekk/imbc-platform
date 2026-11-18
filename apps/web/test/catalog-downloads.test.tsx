import { CATALOG_DOWNLOAD_CONTEXT_HEADER, type CompanyPage } from "@imbc/contracts";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { meKey, type Me } from "@/lib/session";

import en from "../messages/en.json";
import { problem, stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const text = en.catalogDownload;
const person = "00000000-0000-4000-8000-000000000001";
const org = "00000000-0000-4000-8000-000000000002";
const profile = "00000000-0000-4000-8000-000000000010";
const other = "00000000-0000-4000-8000-000000000011";
const companyPath = (id = profile) => `/companies/${id}`;
const companyApi = (id = profile) => `/api/v1/catalog${companyPath(id)}`;
const pdfApi = (id = profile) => `${companyApi(id)}/pdf`;
const exportApi = "/api/v1/catalog/exports";
const pdf = "application/pdf";
const csv = "text/csv; charset=utf-8";
const xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const create = vi.fn(() => "blob:local-test");
const revoke = vi.fn();
let saved: string[];
const isDisabled = (button: HTMLElement) =>
  button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true";

function me(
  role: Me["user"]["role"],
  organizationType: Me["user"]["organizationType"] = role === "operator" ||
  role === "observer" ||
  role === "manufacturer"
    ? role
    : "imbc",
): Me {
  return {
    user: {
      id: person,
      email: "user@imbc.local",
      fullName: null,
      role,
      organizationId: org,
      organizationType,
      locale: "en",
    },
    gates: { mfa: true, responsibility: true },
    homePath: "/dashboard",
  };
}

function company(id = profile): CompanyPage {
  return {
    profileId: id,
    bin: "240100000001",
    nameEn: "Fixture company",
    nameRu: "Компания",
    region: "KZ-ATY",
    commodityGroups: [],
    tnvedCodes: [],
    mainTnved: null,
    headcountTotal: null,
    certificates: [],
    siteSurveyed: false,
    tier: "tier_1",
    unifiedRegister: false,
    worksWithCount: 0,
    updateStatus: "active",
    pendingChanges: false,
    verifiedAt: "2026-11-11T20:00:00Z",
    companyPhone: null,
    companyEmail: null,
  };
}

const attachment = (name: string, media: string) =>
  new Response(new Uint8Array([1, 2, 3]), {
    headers: {
      "content-type": media,
      "content-disposition": `attachment; filename="${name}"`,
    },
  });
const catalog = {
  "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
  "GET /api/v1/dashboard": {
    body: {
      total: 0,
      byRegion: [],
      byCommodityGroup: [],
      siteSurveyed: 0,
      unifiedRegister: 0,
      updateStatus: { active: 0, outdated: 0, unresponsive: 0 },
      tier: { tier_1: 0, tier_2: 0 },
    },
  },
};
const boundTo = (init: RequestInit | undefined, role: string, type: string) => {
  expect(new Headers(init?.headers).get(CATALOG_DOWNLOAD_CONTEXT_HEADER)).toBe(`${person}:${org}:${role}:${type}`);
  expect(init).toMatchObject({ credentials: "same-origin", cache: "no-store", redirect: "error" });
};

beforeEach(() => {
  saved = [];
  vi.stubGlobal(
    "URL",
    class TestUrl extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    if (this.protocol === "blob:") saved.push(this.download);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  create.mockClear();
  revoke.mockClear();
});

describe("catalog binary downloads (OPR-13, OPR-14)", () => {
  it.each([
    ["operator", "operator", "csv", csv],
    ["expert", "imbc", "xlsx", xlsx],
    ["director", "imbc", "csv", csv],
  ] as const)("%s downloads the bound current filtered search", async (role, type, format, mime) => {
    const api = stubApi({
      ...catalog,
      "GET /api/auth/me": { body: me(role) },
      [`POST ${exportApi}`]: (_url, init) => {
        boundTo(init, role, type);
        expect(JSON.parse(String(init?.body))).toMatchObject({
          format,
          filters: { q: "steel", region: ["KZ-ATY"], surveyed: true, sort: "region" },
        });
        return attachment(`manufacturers-2026-11-18.${format}`, mime);
      },
    });
    const { user } = renderRoute("/catalog?q=steel&region=KZ-ATY&surveyed=true&sort=region", { locale: "en" });
    const button = await screen.findByRole("button", { name: text.catalog });
    await waitFor(() => expect(isDisabled(button)).toBe(false));
    await user.click(button);
    await user.click(await screen.findByRole("menuitem", { name: text[format] }));
    await waitFor(() => expect(saved).toEqual([`manufacturers-2026-11-18.${format}`]));
    expect(api.mock.calls.filter(([url]) => url === exportApi)).toHaveLength(1);
  });

  it.each([
    ["observer", "observer"],
    ["operator", "observer"],
    ["administrator", "imbc"],
  ] as const)("does not offer export to %s with organization type %s", async (role, type) => {
    const api = stubApi({ ...catalog, "GET /api/auth/me": { body: me(role, type) } });
    renderRoute("/catalog", { locale: "en" });
    await waitFor(() => expect(api).toHaveBeenCalledWith("/api/auth/me", expect.any(Object)));
    await screen.findByRole("main");
    expect(screen.queryByRole("button", { name: text.catalog })).toBeNull();
    expect(api.mock.calls.filter(([url]) => url === exportApi)).toHaveLength(0);
  });

  it.each(["operator", "observer"] as const)("uses the authorized card PDF projection for %s", async (role) => {
    const api = stubApi({
      "GET /api/auth/me": { body: me(role) },
      [`GET ${companyApi()}`]: { body: company() },
      [`GET ${pdfApi()}`]: (_url, init) => {
        boundTo(init, role, role);
        return attachment("company-240100000001.pdf", pdf);
      },
    });
    const { user } = renderRoute(companyPath(), { locale: "en" });
    const button = await screen.findByRole("button", { name: text.pdf });
    await waitFor(() => expect(isDisabled(button)).toBe(false));
    await user.click(button);
    await waitFor(() => expect(saved).toEqual(["company-240100000001.pdf"]));
    expect(api.mock.calls.filter(([url]) => url === pdfApi())).toHaveLength(1);
    expect(screen.queryByRole("button", { name: text.catalog })).toBeNull();
  });

  it("does not offer a PDF for a refused or mismatched company read", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: me("observer") },
      [`GET ${companyApi()}`]: problem(404, "not_found"),
      [`GET ${companyApi(other)}`]: { body: company() },
    });
    const { router } = renderRoute(companyPath(), { locale: "en" });
    await screen.findByText(en.company.notFound);
    expect(screen.queryByRole("button", { name: text.pdf })).toBeNull();
    await act(() => router.navigate(companyPath(other)));
    await screen.findByRole("heading", { name: company().nameEn });
    expect(screen.queryByRole("button", { name: text.pdf })).toBeNull();
    expect(api.mock.calls.filter(([url]) => String(url).endsWith("/pdf"))).toHaveLength(0);
  });

  it("requires a fresh read of the same card after a different account takes over", async () => {
    const next = me("observer");
    next.user.id = other;
    let switched = false;
    const api = stubApi({
      "GET /api/auth/me": () => Response.json(switched ? next : me("operator")),
      [`GET ${companyApi()}`]: () => (switched ? Response.json({}, { status: 404 }) : Response.json(company())),
    });
    const { queryClient } = renderRoute(companyPath(), { locale: "en" });
    await screen.findByRole("button", { name: text.pdf });
    switched = true;
    await act(async () => {
      queryClient.setQueryData(meKey, next);
    });
    await screen.findByText(en.company.notFound);
    expect(screen.queryByRole("button", { name: text.pdf })).toBeNull();
    expect(api.mock.calls.filter(([url]) => url === companyApi())).toHaveLength(2);
    expect(api.mock.calls.filter(([url]) => url === pdfApi())).toHaveLength(0);
  });

  it.each([403, 409])("does not save refused downloads (%s) and keeps the action guarded", async (status) => {
    const api = stubApi({
      "GET /api/auth/me": { body: me("observer") },
      [`GET ${companyApi()}`]: { body: company() },
      [`GET ${pdfApi()}`]: problem(status, status === 403 ? "forbidden" : "catalog_context_changed"),
    });
    const { user } = renderRoute(companyPath(), { locale: "en" });
    const button = await screen.findByRole("button", { name: text.pdf });
    await waitFor(() => expect(isDisabled(button)).toBe(false));
    await user.click(button);
    expect((await screen.findByRole("alert")).textContent).toContain(text.notAvailable);
    expect(isDisabled(button)).toBe(true);
    expect(api.mock.calls.filter(([url]) => url === pdfApi())).toHaveLength(1);
    expect(create).not.toHaveBeenCalled();
  });

  it("discards a finished response if the selected company changes during the download", async () => {
    let finish!: (response: Response) => void;
    let signal: AbortSignal | null | undefined;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    stubApi({
      "GET /api/auth/me": { body: me("operator") },
      [`GET ${companyApi()}`]: { body: company() },
      [`GET ${companyApi(other)}`]: { body: company(other) },
      [`GET ${pdfApi()}`]: (_url, init) => {
        signal = init?.signal;
        return pending;
      },
    });
    const { router, user } = renderRoute(companyPath(), { locale: "en" });
    const button = await screen.findByRole("button", { name: text.pdf });
    await waitFor(() => expect(isDisabled(button)).toBe(false));
    await user.click(button);
    await screen.findByText(text.preparing);
    await act(() => router.navigate(companyPath(other)));
    const otherButton = await screen.findByRole("button", { name: text.pdf });
    await waitFor(() => expect(isDisabled(otherButton)).toBe(false));
    await act(async () => {
      finish(attachment("company-240100000001.pdf", pdf));
      await pending;
    });
    expect(signal?.aborted).toBe(true);
    expect(saved).toEqual([]);
  });

  it.each(["filters", "actor"] as const)("discards an old export after %s change", async (changed) => {
    let finish!: (response: Response) => void;
    let signal: AbortSignal | null | undefined;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    stubApi({
      ...catalog,
      "GET /api/auth/me": { body: me("operator") },
      [`POST ${exportApi}`]: (_url, init) => {
        signal = init?.signal;
        return pending;
      },
    });
    const { user, queryClient } = renderRoute("/catalog?q=steel", { locale: "en" });
    const button = await screen.findByRole("button", { name: text.catalog });
    await waitFor(() => expect(isDisabled(button)).toBe(false));
    await user.click(button);
    await user.click(await screen.findByRole("menuitem", { name: text.csv }));
    await screen.findByText(text.preparing);
    if (changed === "filters") {
      await user.type(screen.getByPlaceholderText(en.catalog.query), " plate");
      await waitFor(() => expect(signal?.aborted).toBe(true));
    } else {
      const another = me("operator");
      another.user.id = other;
      await act(async () => {
        queryClient.setQueryData(meKey, another);
      });
    }
    await act(async () => {
      finish(attachment("manufacturers-2026-11-18.csv", csv));
      await pending;
    });
    expect(signal?.aborted).toBe(true);
    expect(saved).toEqual([]);
  });

  it("refuses a misleading binary content type and allows retry", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("observer") },
      [`GET ${companyApi()}`]: { body: company() },
      [`GET ${pdfApi()}`]: () => attachment("company-240100000001.pdf", "text/html"),
    });
    const { user } = renderRoute(companyPath(), { locale: "en" });
    const button = await screen.findByRole("button", { name: text.pdf });
    await waitFor(() => expect(isDisabled(button)).toBe(false));
    await user.click(button);
    expect((await screen.findByRole("alert")).textContent).toContain(text.failed);
    expect(isDisabled(button)).toBe(false);
    expect(saved).toEqual([]);
  });
});
