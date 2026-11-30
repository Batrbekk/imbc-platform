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
    expect(document.querySelector('[data-fa="reset-filters"]')).toBeNull();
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
      await user.click(await screen.findByRole("checkbox", { name: /Products/i }));
      await user.keyboard("{Escape}");
    };
    await toggle();
    await user.keyboard("{Escape}");
    expect(router.state.location.search).toBe("");
    expect(f.mock.calls.some(([url]) => String(url).includes("category=products"))).toBe(false);
    await toggle();
    await user.click(document.querySelector(".mobile-filter-apply")!);
    await waitFor(() => expect(router.state.location.search).toContain("category=products"));
    expect(f.mock.calls.some(([url]) => String(url).includes("category=products"))).toBe(true);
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
});
