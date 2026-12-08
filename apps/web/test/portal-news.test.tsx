import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { IntlProvider } from "use-intl";
import en from "../messages/en.json";
import { NewsCard } from "../src/features/portal-news/feed";
describe("OP-07 published card", () => {
  it("displays the real localized news and does not render a manufacturer link when none was authorized", () => {
    const open = vi.fn(),
      n = {
        id: "b5f0be1c-5b8d-4d18-a50d-8aadcd77408e",
        source: "manual" as const,
        trigger: "manual" as const,
        category: "company" as const,
        title: "Released news",
        body: "Public summary",
        publishedAt: "2026-11-29T09:11:00Z",
        company: null,
        target: null,
      };
    render(
      <IntlProvider locale="en" messages={en} timeZone="Asia/Almaty">
        <NewsCard item={n} open={open} />
      </IntlProvider>,
    );
    expect(screen.getByRole("heading", { name: n.title })).toBeTruthy();
    expect(screen.getByText(n.body)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    screen.getByRole("button", { name: "Open news item" }).click();
    expect(open).toHaveBeenCalledWith(n.id);
  });
});

import { waitFor, within } from "@testing-library/react";
import { renderRoute } from "./support/render";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import type { Me } from "@/lib/session";
const article = {
  id: "10000000-0000-4000-8000-000000000003",
  category: "products",
  trigger: "manual",
  source: "manual",
  company: null,
  target: null,
  title: "Pump news",
  body: "Published pumps",
  publishedAt: "2026-11-29T10:00:00Z",
};
const list = {
  items: [article],
  nextCursor: null,
  total: 1,
  limit: 10,
  offset: 0,
  categories: ["products"],
  // Сверка с прототипом 07.12.2026: варианты «Тип события» — типы ленты (`trigger`), подписи карточек.
  triggers: ["manual"],
  companies: [],
};
const itemAdmin = {
  id: article.id,
  source: article.source,
  trigger: article.trigger,
  category: article.category,
  target: null,
  publishedAt: article.publishedAt,
  title: { en: "Pumps", ru: "Насосы", kk: "Сорғылар" },
  body: { en: "Body", ru: "Текст", kk: "Мәтін" },
  profileId: null,
  companyName: null,
  state: "published",
  version: 1,
  updatedAt: article.publishedAt,
};
function me(role: Me["user"]["role"]): Me {
  return {
    user: {
      id: "10000000-0000-4000-8000-000000000001",
      organizationId: "10000000-0000-4000-8000-000000000002",
      role,
      organizationType: role === "operator" ? "operator" : role === "manufacturer" ? "manufacturer" : "imbc",
      fullName: "Test actor",
      email: "staff@fixture.local",
      locale: "en",
    },
    gates: { mfa: true, responsibility: true },
    homePath: role === "administrator" ? "/admin/accounts" : "/dashboard",
  };
}
describe("OP-07 portal route and editorial UI", () => {
  it("director: an empty feed shows the design's text without a reset (newsFeed)", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("director") },
      "GET /api/v1/news": () => Response.json({ ...list, total: 0, items: [] }),
    });
    renderRoute("/news", { locale: "en" });
    await screen.findByText(en.portalNews.emptyFeed);
    // B-10: the toolbar keeps a reserved, inactive reset slot; with no conditions there is nothing to reset.
    expect(document.querySelector('[data-fa="reset-filters"]:not([disabled])')).toBeNull();
  });
  it("waits for a validated response, searches on the server, and resets a real empty result", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/news": (u) =>
        Response.json(u.searchParams.get("q") === "absent" ? { ...list, total: 0, items: [] } : list),
    });
    const { user, router } = renderRoute("/news", { locale: "en" });
    await screen.findByRole("heading", { name: article.title });
    expect(document.querySelector('[data-screen="OP-07"] [data-cabinet-result="news-feed"] article')).toBeTruthy();
    const q = screen.getByPlaceholderText(en.portalNews.search);
    await user.type(q, "absent");
    await screen.findByText(en.portalNews.empty);
    expect(router.state.location.search).toContain("q=absent");
    expect(screen.queryByText(article.title)).toBeNull();
    // SYS-05: an empty result has no card of the hidden pagination under the empty state (no empty strip).
    expect(document.querySelectorAll('[data-screen="OP-07"] > .imbc-card.overflow-hidden')).toHaveLength(0);
    await user.click(document.querySelector('[data-fa="reset-filters"]')!);
    await screen.findByRole("heading", { name: article.title });
    expect(router.state.location.search).toBe("");
  });
  it("keeps phone filters local until applied; cancel leaves the URL and server results intact", async () => {
    mockSmallScreen(true);
    const f = stubApi({ "GET /api/auth/me": { body: me("operator") }, "GET /api/v1/news": { body: list } });
    const { user, router } = renderRoute("/news", { locale: "en" });
    await screen.findByRole("heading", { name: article.title });
    const toggle = async () => {
      await user.click(document.querySelector('[data-screen="OP-07"] .mobile-filter-trigger')!);
      const d = within(await screen.findByRole("dialog"));
      await user.click(d.getByRole("button", { name: /Event type/i }));
      await user.click(await screen.findByRole("checkbox", { name: /IMBC announcement/i }));
      await user.keyboard("{Escape}");
    };
    await toggle();
    await user.keyboard("{Escape}");
    expect(router.state.location.search).toBe("");
    expect(f.mock.calls.some(([url]) => String(url).includes("trigger=manual"))).toBe(false);
    await toggle();
    await user.click(document.querySelector(".mobile-filter-apply")!);
    await waitFor(() => expect(router.state.location.search).toContain("trigger=manual"));
    expect(f.mock.calls.some(([url, init]) => String(url).includes("trigger=manual") &&
      new Headers(init?.headers).get("accept")?.includes("application/vnd.imbc.news-facets+json"))).toBe(true);
  });
  it("never turns an invalid 200 reply into an empty success", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/news": { body: { ...list, items: [{ ...article, body: null }] } },
    });
    renderRoute("/news", { locale: "en" });
    await screen.findByText(en.portalNews.error);
    expect(document.querySelector('[data-cabinet-result="news-feed"]')).toBeNull();
  });
  it("allows phone previews only; on desktop requires all translations before a single publication request", async () => {
    const media=mockSmallScreen(true);
    let saved: Record<string, unknown> | undefined;
    let header: string | null = null;
    stubApi({
      "GET /api/auth/me": { body: me("administrator") },
      "GET /api/v1/admin/news": { body: { items: [itemAdmin], total: 1, offset: 0, limit: 10 } },
      "GET /api/v1/admin/news/companies": { body: [] },
      "POST /api/v1/admin/news": async (_url, init) => {
        saved = JSON.parse(String(init?.body));
        header = new Headers(init?.headers).get("x-imbc-news-context");
        return Response.json(itemAdmin, { status: 201 });
      },
    });
    const { user } = renderRoute("/admin/content/news", { locale: "en" });
    await screen.findByRole("button", { name: "Pumps" });
    expect(document.querySelector('[data-cabinet-result="admin-news"] .mobile-card-open')).toBeTruthy();
    expect(document.querySelector('[data-cabinet-result="admin-news"] table')).toBeNull();
    expect(screen.queryByRole("button",{name:en.portalNews.add})).toBeNull();
    media.set(false);
    await user.click(screen.getByRole("button", { name: en.portalNews.add }));
    const dialog = await screen.findByRole("dialog");
    // P2-11: a form offers «Cancel» on the left and its concrete action on the right; «Close» belongs to a preview.
    expect(within(dialog).getAllByRole("button").filter((b) => b.closest("footer")).map((b) => b.textContent)).toEqual([
      en.portalNews.cancel,
      en.portalNews.publish,
    ]);
    await user.click(within(dialog).getByRole("button", { name: en.portalNews.publish }));
    expect(saved).toBeUndefined();
    expect(within(dialog).getByText(en.portalNews.missing)).toBeTruthy();
    for (const [tag, text] of [
      ["РУС", "новость"],
      ["ҚАЗ", "жаңалық"],
      ["ENG", "news"],
    ]) {
      await user.click(within(dialog).getByRole("tab", { name: tag }));
      const fields = within(within(dialog).getByRole("tabpanel")).getAllByRole("textbox");
      await user.type(fields[0]!, text!);
      await user.type(fields[1]!, text!);
    }
    await user.click(within(dialog).getByRole("button", { name: en.portalNews.publish }));
    await waitFor(() =>
      expect(saved).toMatchObject({
        state: "published",
        title: { en: "news", kk: "жаңалық", ru: "новость" },
        body: { en: "news", kk: "жаңалық", ru: "новость" },
      }),
    );
    expect(header).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  it("B-24: «Source» and «Visibility» facets go to the server with the search, from page 1, and come off one chip at a time", async () => {
    const api = stubApi({
      "GET /api/auth/me": { body: me("administrator") },
      "GET /api/v1/admin/news": { body: { items: [itemAdmin], total: 1, offset: 0, limit: 10 } },
      "GET /api/v1/admin/news/companies": { body: [] },
    });
    const { user } = renderRoute("/admin/content/news", { locale: "en" });
    await screen.findByRole("button", { name: "Pumps" });
    const last = () => {
      const urls = api.mock.calls.map(([u]) => new URL(String(u), window.location.origin)).filter((u) => u.pathname === "/api/v1/admin/news");
      const u = urls.at(-1)!;
      return { source: u.searchParams.getAll("source"), state: u.searchParams.getAll("state"), offset: u.searchParams.get("offset") };
    };
    const t = en.portalNews;
    await user.click(screen.getByRole("button", { name: new RegExp("^" + t.source) }));
    await user.click(await screen.findByRole("checkbox", { name: t.manual }));
    await user.click(screen.getByRole("button", { name: en.portal.ui.done }));
    await user.click(screen.getByRole("button", { name: new RegExp("^" + t.visibility) }));
    await user.click(await screen.findByRole("checkbox", { name: t.hidden }));
    await user.click(await screen.findByRole("checkbox", { name: t.published }));
    await user.click(screen.getByRole("button", { name: en.portal.ui.done }));
    await waitFor(() => expect(last()).toEqual({ source: ["manual"], state: ["hidden", "published"], offset: "0" }));
    // Each active condition is a chip of its own.
    await user.click(document.querySelector<HTMLButtonElement>('[data-fa="remove-filter"][data-fv=\'["editorialNews","state","hidden"]\']')!);
    await waitFor(() => expect(last()).toEqual({ source: ["manual"], state: ["published"], offset: "0" }));
    await user.click(document.querySelector<HTMLButtonElement>('[data-fa="reset-filters"][data-fv="editorialNews"]:not([disabled])')!);
    // «Reset» clears every condition; the unfiltered first page is the query the register opened with.
    await waitFor(() => expect(document.querySelector('[data-fa="remove-filter"]')).toBeNull());
    expect(api.mock.calls.some(([u]) => { const x = new URL(String(u), window.location.origin); return x.pathname === "/api/v1/admin/news" && !x.searchParams.has("source") && !x.searchParams.has("state"); })).toBe(true);
  });
  it("A-27: a retry after a lost answer repeats the same creation key, so the server replays it instead of a second item", async () => {
    const keys: (string | null)[] = [];
    stubApi({
      "GET /api/auth/me": { body: me("administrator") },
      "GET /api/v1/admin/news": { body: { items: [itemAdmin], total: 1, offset: 0, limit: 10 } },
      "GET /api/v1/admin/news/companies": { body: [] },
      "POST /api/v1/admin/news": async (_url, init) => {
        keys.push(new Headers(init?.headers).get("idempotency-key"));
        return keys.length === 1 ? Response.json({ code: "unavailable" }, { status: 503 }) : Response.json(itemAdmin, { status: 201 });
      },
    });
    const { user } = renderRoute("/admin/content/news", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.portalNews.add }));
    const dialog = await screen.findByRole("dialog");
    for (const tag of ["РУС", "ҚАЗ", "ENG"]) {
      await user.click(within(dialog).getByRole("tab", { name: tag }));
      const fields = within(within(dialog).getByRole("tabpanel")).getAllByRole("textbox");
      await user.type(fields[0]!, "news " + tag);
      await user.type(fields[1]!, "text " + tag);
    }
    await user.click(within(dialog).getByRole("button", { name: en.portalNews.publish }));
    await within(dialog).findByText(en.portalNews.saveError);
    const retry = within(dialog).getByRole("button", { name: en.portalNews.publish });
    expect(retry.hasAttribute("disabled")).toBe(false);
    await user.click(retry);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });
});

// OP-07 «Дайджест новостей» — preliminary, owner's decision 30.11.2026 (delta v1.4): on the platform only, no email.
describe("OP-07 news digest on the platform", () => {
  const digest = (over: Record<string, unknown> = {}) => ({
    enabled: true, frequency: "weekly", version: 0, period: { from: "2026-11-23", to: "2026-11-29" }, ...over,
  });
  const prefs = { items: [{ category: "publications", inApp: true, email: false, emailConfigurable: false, version: 1 }] };
  it("shows the state on the button and the previous week's digest; «Show all» applies the period", async () => {
    const calls: string[] = [];
    stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/news/digest": { body: digest() },
      "GET /api/v1/news": (u) => {
        calls.push(u.search);
        return Response.json(u.searchParams.get("limit") === "3" ? { ...list, total: 4 } : list);
      },
    });
    const { user, router } = renderRoute("/news", { locale: "en" });
    const button = await screen.findByRole("button", { name: en.portalNews.digest.configure.replace("{state}", en.portalNews.digest.frequency.weekly) });
    expect(button.textContent).toContain(en.portalNews.digest.title);
    const card = await screen.findByRole("region", { name: en.portalNews.digest.summaryWeekly });
    expect(within(card).getByText("4 news items")).toBeTruthy();
    expect(within(card).getByText(article.title)).toBeTruthy();
    expect(calls.some((s) => s.includes("from=2026-11-23") && s.includes("to=2026-11-29"))).toBe(true);
    await user.click(within(card).getByRole("button", { name: en.portalNews.digest.showAll }));
    await waitFor(() => expect(router.state.location.search).toBe("?from=2026-11-23&to=2026-11-29"));
  });
  it("«Immediately» and «Off» show no digest card; the panel requires explicit email consent and saves it against the version", async () => {
    let saved: unknown;
    stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/news/digest": { body: digest({ frequency: "immediate", period: null, version: 2 }) },
      "PUT /api/v1/news/digest": (_u, init) => {
        saved = JSON.parse(String(init?.body));
        return Response.json(digest({ frequency: "monthly", version: 3, period: { from: "2026-10-01", to: "2026-10-31" } }));
      },
      "GET /api/v1/news": { body: list },
      "GET /api/v1/notifications/settings": { body: prefs },
    });
    const { user } = renderRoute("/news", { locale: "en" });
    const button = await screen.findByRole("button", { name: en.portalNews.digest.configure.replace("{state}", en.portalNews.digest.frequency.immediate) });
    expect(screen.queryByRole("region", { name: en.portalNews.digest.summaryWeekly })).toBeNull();
    await user.click(button);
    const panel = within(await screen.findByRole("dialog"));
    expect(panel.getByRole("switch", { name: en.portalNews.digest.title }).getAttribute("aria-checked")).toBe("true");
    expect(panel.getByText(en.portalNews.digest.description)).toBeTruthy();
    await user.click(panel.getByRole("radio", { name: en.portalNews.digest.frequency.monthly }));
    const optIn = panel.getByRole("checkbox", {name:en.portalNews.digest.emailOptIn}) as HTMLInputElement;
    expect(optIn.checked).toBe(false);
    await user.click(optIn);
    await user.click(panel.getByRole("button", { name: en.portalNotices.panel.save }));
    await waitFor(() => expect(saved).toEqual({ emailEnabled:true, enabled: true, frequency: "monthly", expectedVersion: 2 }));
    await screen.findByRole("region", { name: en.portalNews.digest.summaryMonthly });
  });
  it("B-10: the observer and the director search the feed, filter by event type and reset a real empty result", async () => {
    for (const role of ["observer", "director"] as const) {
      const f = stubApi({
        "GET /api/auth/me": { body: me(role) },
        "GET /api/v1/news": (u) =>
          Response.json(u.searchParams.get("q") === "zzz_qa" ? { ...list, total: 0, items: [] } : list),
      });
      const { user, router } = renderRoute("/news", { locale: "en" });
      await screen.findByRole("heading", { name: article.title });
      expect(screen.getByRole("button", { name: /Event type/i })).toBeTruthy();
      await user.type(screen.getByPlaceholderText(en.portalNews.search), "zzz_qa");
      await screen.findByText(en.portalNews.empty);
      expect(router.state.location.search).toContain("q=zzz_qa");
      expect(f.mock.calls.some(([u]) => String(u).includes("q=zzz_qa"))).toBe(true);
      await user.click(document.querySelector('[data-fa="reset-filters"]')!);
      await screen.findByRole("heading", { name: article.title });
      expect(router.state.location.search).toBe("");
      router.dispose();
      document.body.innerHTML = "";
    }
  });
  it("is the operator's: the observer and the director see the feed without the digest", async () => {
    for (const role of ["observer", "director"] as const) {
      const f = stubApi({ "GET /api/auth/me": { body: me(role) }, "GET /api/v1/news": { body: list } });
      const view = renderRoute("/news", { locale: "en" });
      await screen.findByRole("heading", { name: article.title });
      expect(screen.queryByRole("button", { name: new RegExp(en.portalNews.digest.title) })).toBeNull();
      expect(f.mock.calls.some(([u]) => String(u).includes("/news/digest"))).toBe(false);
      view.router.dispose();
      document.body.innerHTML = "";
    }
  });
});
