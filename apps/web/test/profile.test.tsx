// Seven-section overview, verified metadata and source ownership (GEN-11, MAN-21, MAN-41, MAN-46).
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { stubApi } from "./support/api";
import { MANUFACTURER, overview, ownProfile, uuid } from "./support/profile-fixtures";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const OWN = "/api/v1/profiles/own";
const SECTIONS = `${OWN}/sections`;
const submissionFixture = (profile = ownProfile(), sections = overview()) => ({
  profileId: profile.profileId,
  profileStatus: sections.profileStatus,
  activeAssignmentId: sections.hasPendingChanges ? uuid(900) : null,
  hasUnsubmittedChanges: sections.sections.some((section) => section.hasWorkingChanges),
});
const w = en.manufacturerProfileWorkspace;
/** The workspace has loaded when its section rail is shown. */
const loaded = () => screen.findByRole("navigation", { name: w.sections });
const stubOverview = (body = ownProfile(), sections = overview()) => stubApi({
  "GET /api/auth/me": { body: MANUFACTURER },
  [`GET ${OWN}`]: { body },
  [`GET ${SECTIONS}`]: { body: sections },
  [`GET ${OWN}/submission`]: { body: submissionFixture(body, sections) },
});

describe("seven-section manufacturer overview", () => {
  it("opens all seven implemented sections from API availability", async () => {
    const sections = overview();
    sections.completenessPct = 100;
    sections.sections = sections.sections.map((item, index) => ({ ...item, available: true,
      revisionId: `00000000-0000-4000-8000-${String(800 + index).padStart(12, "0")}`,
      revisionState: "verified", revisionOrigin: "manufacturer", completeness: { percent: 100, missing: [] } }));
    stubOverview(ownProfile(), sections);
    renderRoute("/profile", { locale: "en" });
    await loaded();
    const page = within(screen.getByRole("main"));
    expect(within(page.getByRole("navigation",{name:en.manufacturerProfileWorkspace.sections})).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/profile/main-information", "/profile/contacts", "/profile/personnel", "/profile/certificates", "/profile/documents", "/profile/products", "/profile/production",
    ]);
    expect(page.queryByText(en.profileEditor.soon)).toBeNull();
    // PP:574: «N из 7 секций заполнено» under the server's completeness percentage.
    expect(page.getByRole("progressbar",{name:w.progress}).getAttribute("aria-valuenow")).toBe("100");
    expect(page.getByText("7 of 7 sections complete")).toBeTruthy();
  });


  it("has seven sections, two editable entry links, five coming-soon sections and the six-section denominator", async () => {
    const mock = stubOverview();
    renderRoute("/profile", { locale: "en" });
    await loaded();
    const page = within(screen.getByRole("main"));
    const rail=page.getByRole("navigation",{name:en.manufacturerProfileWorkspace.sections});
    expect(rail.children).toHaveLength(7);
    expect([...rail.children].map(x=>x.textContent)).toEqual(["main_information","contacts","personnel","certificates","documents","products","production"].map(k=>en.profileEditor.sections[k as keyof typeof en.profileEditor.sections]));
    expect(within(rail).getAllByRole("link").map(link=>link.getAttribute("href"))).toEqual(["/profile/main-information","/profile/contacts"]);
    expect(rail.querySelectorAll('[aria-disabled="true"]')).toHaveLength(5);
    expect(page.getByRole("progressbar",{name:en.manufacturerProfileWorkspace.progress}).getAttribute("aria-valuenow")).toBe("33");
    // The percentage keeps the six mandatory sections (33 %); the caption counts all seven, as in the prototype.
    expect(page.getByText("2 of 7 sections complete")).toBeTruthy();
    expect(page.queryByText(/Shareholders|Акционеры/i)).toBeNull();
    expect(page.queryByRole("region", { name: en.profile.adata.title })).toBeNull();
    expect(mock.mock.calls.some(([url]) => String(url).includes("/adata"))).toBe(false);
  });

  it("MFR-02: the profile page has no separate profile summary; status, tier and dates live on the overview", async () => {
    // Owner's review of 30.11.2026: «Сведения о профиле» is not part of the approved profile page.
    stubOverview(ownProfile({ completenessPct: 100 }));
    renderRoute("/profile", { locale: "ru" });
    await screen.findByRole("navigation", { name: ru.manufacturerProfileWorkspace.sections });
    const page = within(screen.getByRole("main"));
    expect(page.queryByText(ru.manufacturerProfileWorkspace.additional)).toBeNull();
    expect(page.queryByText(ru.profile.accountHint)).toBeNull();
    expect(page.queryByText(ru.profile.registeredAt)).toBeNull();
  });

  it("announces sent pending changes in the workspace and offers no editing", async () => {
    stubOverview(ownProfile({ hasPendingChanges: true }), overview({ hasPendingChanges: true }));
    renderRoute("/profile", { locale: "en" });
    expect(await screen.findByText(w.pending)).toBeTruthy();
    expect(screen.queryByRole("button", { name: w.edit })).toBeNull();
  });

  it("does not announce review for saved but unsent working changes", async () => {
    const sections = overview();
    sections.sections[0].hasWorkingChanges = true;
    stubOverview(ownProfile(), sections);
    renderRoute("/profile", { locale: "en" });
    await loaded();
    expect(screen.queryByText(w.pending)).toBeNull();
    expect(screen.queryByText(w.waiting)).toBeNull();
  });

  it.each([["kk", kk], ["ru", ru], ["en", en]] as const)("uses one %s page title", async (locale, messages) => {
    stubOverview();
    renderRoute("/profile", { locale });
    await screen.findByRole("navigation", { name: messages.manufacturerProfileWorkspace.sections });
    expect(screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)).toEqual([messages.manufacturerProfileWorkspace.title]);
    await waitFor(() => expect(document.title).toBe(`${messages.manufacturerProfileWorkspace.title} · ${messages.common.appName}`));
    expect(document.querySelectorAll("title")).toHaveLength(1);
  });

  it.each([OWN, SECTIONS])("shows a failed %s request honestly and retries both profile scopes", async (failedPath) => {
    let fail = true;
    const reply = (path: string, body: unknown) => () => fail && path === failedPath
      ? Response.json({ status: 503, code: "unavailable", title: "unavailable" }, { status: 503 })
      : Response.json(body);
    const mock = stubApi({
      "GET /api/auth/me": { body: MANUFACTURER },
      [`GET ${OWN}`]: reply(OWN, ownProfile()),
      [`GET ${SECTIONS}`]: reply(SECTIONS, overview()),
      [`GET ${OWN}/submission`]: { body: submissionFixture() },
    });
    const { user } = renderRoute("/profile", { locale: "en" });
    expect(await screen.findByText(en.profile.loadError)).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    fail = false;
    await user.click(screen.getByRole("button", { name: en.common.retry }));
    await loaded();
    expect(screen.queryByText(en.profile.loadError)).toBeNull();
    for (const path of [OWN, SECTIONS]) expect(mock.mock.calls.filter(([url]) => String(url) === path)).toHaveLength(2);
  });
});
