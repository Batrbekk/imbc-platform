import {
  SECTION_KINDS,
  profileFreshnessConfirmSchema,
  profileFreshnessSchema,
  type ProfileFreshness,
  type ProfileFreshnessConfirm,
  type ProfileFreshnessView,
} from "@imbc/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { problem, stubApi, type ApiReply } from "./support/api";
import { MANUFACTURER, mainSection, overview, ownProfile, uuid } from "./support/profile-fixtures";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

const OWN = "/api/v1/profiles/own";
const FRESHNESS = `${OWN}/freshness`;
const t = en.profileFreshness;
const AT = "2026-11-18T09:30:00.000Z";
const EXPECTED = {
  expectedAccountId: MANUFACTURER.user.id,
  expectedOrganizationId: MANUFACTURER.user.organizationId,
  expectedProfileId: uuid(10),
};
const state = (overrides: Partial<ProfileFreshnessView> = {}): ProfileFreshnessView => ({
  profileId: uuid(10),
  organizationId: MANUFACTURER.user.organizationId,
  accountId: MANUFACTURER.user.id,
  state: "active",
  anchorOn: "2026-08-16",
  currentQuarterOn: "2026-11-16",
  responseDueOn: "2026-11-23",
  missedQuarters: 0,
  outdatedByCertificate: false,
  generation: "12",
  version: 34,
  confirmedSections: [],
  updatedAt: AT,
  canConfirm: true,
  ...overrides,
});
const historySnapshot = profileFreshnessSchema.strip();
const snapshot = (value: ProfileFreshnessView): ProfileFreshness => historySnapshot.parse(value);
function receipt(request: ProfileFreshnessConfirm, value: ProfileFreshnessView) {
  return Response.json({
    operationId: uuid(203),
    profileId: value.profileId,
    kind: request.sectionKind ? "section" : "quarter",
    sectionKind: request.sectionKind,
    confirmedAt: AT,
    state: snapshot(value),
  }, { status: 201 });
}
function currentApi(handlers: Record<string, ApiReply>, status: "verified" | "draft" = "verified") {
  return stubApi({
    "GET /api/auth/me": { body: MANUFACTURER },
    [`GET ${OWN}`]: { body: ownProfile({ status }) },
    [`GET ${OWN}/sections`]: { body: overview({ profileStatus: status }) },
    [`GET ${OWN}/submission`]: { body: {
      profileId: uuid(10), profileStatus: status, activeAssignmentId: null, hasUnsubmittedChanges: false,
    } },
    [`GET ${OWN}/sections/main_information`]: { body: mainSection({ profileStatus: status, revisionState: "verified" }) },
    ...handlers,
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const panel = () => screen.findByRole("region", { name: t.title }, { timeout: 4000 });
const request = (init: RequestInit | undefined) => profileFreshnessConfirmSchema.parse(JSON.parse(String(init?.body)));

it("shows the verified profile's server dates and sends one deliberate whole-profile confirmation", async () => {
  let latest = state({ state: "outdated", missedQuarters: 1, outdatedByCertificate: true });
  const writes: ProfileFreshnessConfirm[] = [];
  const send = deferred<Response>();
  const fetch = currentApi({
    [`GET ${FRESHNESS}`]: () => Response.json(latest),
    [`POST ${FRESHNESS}/confirm`]: (_url, init) => {
      writes.push(request(init));
      return send.promise;
    },
  });
  const { user } = renderRoute("/profile", { locale: "en" });
  const card = within(await panel());
  const confirm = await card.findByRole<HTMLButtonElement>("button", { name: t.confirmProfile });
  expect(card.getByText(en.catalog.status.outdated)).toBeTruthy();
  expect(card.getByText(t.certificate)).toBeTruthy();
  expect(card.getByText(t.responseDue).nextElementSibling?.querySelector("time")?.dateTime).toBe("2026-11-23");
  expect(card.getByText(t.quarterDate).nextElementSibling?.querySelector("time")?.dateTime).toBe("2026-11-16");
  expect(writes).toHaveLength(0);

  await user.dblClick(confirm);
  expect(writes).toEqual([{ ...EXPECTED, operationKey: expect.any(String), generation: "12", version: 34, sectionKind: null }]);
  expect(confirm.disabled).toBe(true);
  expect(card.getByText(en.catalog.status.outdated)).toBeTruthy();

  latest = state({ generation: "13", version: 35, anchorOn: "2026-11-18", currentQuarterOn: "2027-02-18", responseDueOn: null });
  await act(async () => send.resolve(receipt(writes[0], latest)));
  await card.findByText(en.catalog.status.active);
  expect(card.queryByText(t.responseDue)).toBeNull();
  expect(card.getByText(t.quarterDate).nextElementSibling?.querySelector("time")?.dateTime).toBe("2027-02-18");
  expect(fetch.mock.calls.filter(([url]) => url === FRESHNESS).length).toBeGreaterThanOrEqual(2);
  expect(fetch.mock.calls.some(([url]) => String(url).includes("/history"))).toBe(false);
});

it("lists exactly seven unresponsive sections, confirms the last from its prefilled page and waits for the state read", async () => {
  const prior = state({ state: "unresponsive", missedQuarters: 2, responseDueOn: null, confirmedSections: SECTION_KINDS.slice(1) });
  const latest = state({ generation: "13", version: 35, anchorOn: "2026-11-18", currentQuarterOn: "2027-02-18", responseDueOn: null });
  let live: ApiReply = { body: prior };
  const newRead = deferred<Response>();
  const history = {
    total: 1,
    items: [{ id: uuid(201), actorId: MANUFACTURER.user.id, at: AT, action: "profile.update.confirmation",
      before: snapshot(prior), after: snapshot(latest) }],
  };
  const writes: ProfileFreshnessConfirm[] = [];
  const approved = mainSection({ profileStatus: "verified", revisionState: "verified", readOnly: true });
  approved.data.editable.companyPhone = "+77001231212";
  const draft = mainSection({ profileStatus: "verified", revisionState: "working", revisionId: uuid(78) });
  draft.data.editable.companyPhone = "+77001111111";
  currentApi({
    [`GET ${OWN}/sections/main_information`]: { body: draft },
    [`GET ${OWN}/sections/main_information/verified`]: { body: {
      accountId: prior.accountId, organizationId: prior.organizationId, profileId: prior.profileId,
      generation: prior.generation, section: approved,
    } },
    [`GET ${FRESHNESS}`]: (url, init) => typeof live === "function" ? live(url, init) : Response.json(live.body),
    [`POST ${FRESHNESS}/confirm`]: (_url, init) => {
      const body = request(init);
      writes.push(body);
      live = () => newRead.promise;
      // Deliberately deliver a historical receipt; the latest state is separate and still loading.
      return receipt(body, latest);
    },
    [`GET ${FRESHNESS}/history?offset=0&limit=25`]: { body: history },
  });
  const { user } = renderRoute("/profile", { locale: "en" });
  const card = within(await panel());
  const list = within(await card.findByRole("list", { name: "Sections confirmed: 6 of 7" }));
  expect(list.getAllByRole("listitem")).toHaveLength(7);
  expect(list.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(
    SECTION_KINDS.map((kind) => `/profile/${kind.replaceAll("_", "-")}`),
  );
  expect(list.getAllByText(t.sectionConfirmed)).toHaveLength(6);
  expect(list.getByText(t.sectionPending)).toBeTruthy();
  expect(card.queryByRole("button", { name: t.confirmProfile })).toBeNull();

  await user.click(list.getByRole("link", { name: en.profileEditor.sections.main_information }));
  await screen.findByText("ТОО «Adata Металл»");
  const section = within(await screen.findByRole("region", { name: t.sectionTitle }));
  expect(writes).toHaveLength(0);
  // The working value is shown in the read view (Property, PP:267), not as a field; the phone is formatted as in the prototype.
  const workingField = await screen.findByText("+7 (700) 111-11-11");
  expect(section.queryByRole("button", { name: t.confirmSection })).toBeNull();
  await user.click(section.getByRole("button", { name: t.showVerified }));
  const reviewedField = await section.findByLabelText(en.profileEditor.companyPhone, { selector: "textarea" }) as HTMLTextAreaElement;
  // P2-13: the stored E.164 number is shown with the Kazakhstan mask.
  expect(reviewedField.value).toBe("+7 (700) 123-12-12");
  expect(reviewedField.readOnly).toBe(true);
  await user.click(section.getByText(en.profileEditor.companyPhone, { selector: "label" }));
  expect(document.activeElement).toBe(reviewedField);
  expect(workingField.textContent).toBe("+7 (700) 111-11-11");
  expect(section.queryByDisplayValue("+77001111111")).toBeNull();
  await user.click(await section.findByRole("button", { name: t.confirmSection }));
  await waitFor(() => expect(writes).toEqual([{ ...EXPECTED, operationKey: expect.any(String), generation: "12", version: 34, sectionKind: "main_information" }]));
  await section.findByText(/Confirmation recorded on/);
  expect(section.queryByText(t.sectionConfirmed)).toBeNull();
  expect(section.getByRole<HTMLButtonElement>("button", { name: t.confirming }).disabled).toBe(true);
  live = { body: latest };
  await act(async () => newRead.resolve(Response.json(latest)));
  await waitFor(() => expect(section.queryByRole("button", { name: t.confirming })).toBeNull());

  await user.click(section.getByRole("link", { name: t.backToFreshness }));
  const revised = within(await panel());
  await revised.findByText(en.catalog.status.active);
  expect(revised.queryByText("Sections confirmed: 6 of 7")).toBeNull();
  await user.click(revised.getByRole("button", { name: t.showHistory }));
  const log = within(await revised.findByRole("region", { name: t.history }));
  await log.findByText(`Section confirmed: ${en.profileEditor.sections.main_information}`);
  expect(log.getByText(`${en.catalog.status.unresponsive} → ${en.catalog.status.active}`)).toBeTruthy();
  expect(log.getByText(/11\/18\/26/).getAttribute("datetime")).toBe(AT);
});

it("requires a new explicit click after a stale round changes to unresponsive", async () => {
  // MFR-02: the profile page shows this panel only when action is needed (outdated or unresponsive).
  let latest = state({ state: "outdated", missedQuarters: 1 });
  const writes: ProfileFreshnessConfirm[] = [];
  currentApi({
    [`GET ${FRESHNESS}`]: () => Response.json(latest),
    [`POST ${FRESHNESS}/confirm`]: (url, init) => {
      writes.push(request(init));
      latest = state({ state: "unresponsive", version: 35, missedQuarters: 2, responseDueOn: null });
      const reply = problem(409, "quarterly_changed");
      if (typeof reply !== "function") throw new Error("Invalid test reply");
      return reply(url, init);
    },
  });
  const { user } = renderRoute("/profile", { locale: "en" });
  const card = within(await panel());
  await user.click(await card.findByRole("button", { name: t.confirmProfile }));
  await card.findByText(t.stateChanged);
  await card.findByRole("list", { name: "Sections confirmed: 0 of 7" });
  expect(writes).toHaveLength(1);
  expect(card.queryByRole("button", { name: t.tryConfirmAgain })).toBeNull();
  expect(card.queryByRole("button", { name: t.confirmProfile })).toBeNull();
});

it("refreshes the signed-in account after a conflict and requires a new confirmation", async () => {
  const otherAccount = { ...MANUFACTURER, user: { ...MANUFACTURER.user, id: uuid(705) } };
  const otherSession = deferred<void>();
  // MFR-02: the profile page shows this panel only when action is needed (outdated or unresponsive).
  let latest = state({ state: "outdated", missedQuarters: 1 });
  const writes: ProfileFreshnessConfirm[] = [];
  currentApi({
    "GET /api/auth/me": () => writes.length === 0 ? Response.json(MANUFACTURER) : otherSession.promise.then(() => Response.json(otherAccount)),
    [`GET ${FRESHNESS}`]: () => Response.json(latest),
    [`POST ${FRESHNESS}/confirm`]: (url, init) => {
      const body = request(init);
      writes.push(body);
      if (writes.length === 1) {
        const reply = problem(409, "quarterly_scope_changed");
        if (typeof reply !== "function") throw new Error("Invalid test reply");
        return reply(url, init);
      }
      return receipt(body, latest);
    },
  });
  const { user } = renderRoute("/profile", { locale: "en" });
  const oldCard = within(await panel());
  await user.click(await oldCard.findByRole("button", { name: t.confirmProfile }));
  await oldCard.findByText(t.scopeChanged);
  expect(oldCard.queryByRole("button", { name: t.confirmProfile })).toBeNull();
  latest = state({ state: "outdated", missedQuarters: 1, accountId: otherAccount.user.id });
  await act(async () => otherSession.resolve());
  const card = within(await panel());
  const confirm = await card.findByRole("button", { name: t.confirmProfile });
  await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
  expect(writes).toHaveLength(1);
  await user.click(confirm);
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes.map((entry) => entry.expectedAccountId)).toEqual([MANUFACTURER.user.id, otherAccount.user.id]);
  expect(writes[1].operationKey).not.toBe(writes[0].operationKey);
});

it("retries a transport failure with exactly the same idempotency key and observed state", async () => {
  // MFR-02: the profile page shows this panel only when action is needed (outdated or unresponsive).
  let latest = state({ state: "outdated", missedQuarters: 1 });
  const writes: ProfileFreshnessConfirm[] = [];
  currentApi({
    [`GET ${FRESHNESS}`]: () => Response.json(latest),
    [`POST ${FRESHNESS}/confirm`]: (_url, init) => {
      const body = request(init);
      writes.push(body);
      if (writes.length === 1) throw new TypeError("local transient transport failure");
      latest = state({ generation: "13", version: 35, responseDueOn: null });
      return receipt(body, latest);
    },
  });
  const { user } = renderRoute("/profile", { locale: "en" });
  const card = within(await panel());
  await user.click(await card.findByRole("button", { name: t.confirmProfile }));
  await card.findByText(t.retryConfirm);
  expect(writes).toHaveLength(1);
  await user.click(card.getByRole("button", { name: t.tryConfirmAgain }));
  await card.findByText(/Confirmation recorded on/);
  expect(writes).toEqual([writes[0], writes[0]]);
});

it("keeps the profile read-only when the latest permission is absent or the write is refused", async () => {
  // MFR-02: the profile page shows this panel only when action is needed (outdated or unresponsive).
  let latest = state({ state: "outdated", missedQuarters: 1 });
  let writes = 0;
  currentApi({
    [`GET ${FRESHNESS}`]: () => Response.json(latest),
    [`POST ${FRESHNESS}/confirm`]: (url, init) => {
      writes += 1;
      latest = state({ canConfirm: false });
      const reply = problem(403, "forbidden");
      if (typeof reply !== "function") throw new Error("Invalid test reply");
      return reply(url, init);
    },
  });
  const { user } = renderRoute("/profile", { locale: "en" });
  const card = within(await panel());
  await user.click(await card.findByRole("button", { name: t.confirmProfile }));
  await card.findByText(t.permissionLost);
  await card.findByText(t.readOnly);
  expect(card.queryByRole("button", { name: t.confirmProfile })).toBeNull();
  expect(card.queryByText(/Confirmation recorded on/)).toBeNull();
  expect(writes).toBe(1);
});

it("does not load or offer confirmations on a non-verified profile", async () => {
  const requests = currentApi({ [`GET ${FRESHNESS}`]: { body: state() } }, "draft");
  renderRoute("/profile", { locale: "en" });
  await screen.findByRole("navigation", { name: en.manufacturerProfileWorkspace.sections });
  expect(screen.queryByRole("region", { name: t.title })).toBeNull();
  expect(requests.mock.calls.some(([url]) => String(url).includes(FRESHNESS))).toBe(false);
});

for (const [locale, messages, date] of [["kk", kk, "23.11.2026"], ["ru", ru, /23 нояб./]] as const) {
  it(`uses the server's read-only state and localized dates and history in ${locale}`, async () => {
    // MFR-02: the profile page shows this panel only when action is needed.
    const active = state({ state: "outdated", missedQuarters: 1, canConfirm: false });
    currentApi({
      [`GET ${FRESHNESS}`]: { body: active },
      [`GET ${FRESHNESS}/history?offset=0&limit=25`]: { body: {
        total: 26,
        items: [{ id: uuid(201), actorId: null, at: AT, action: "profile.freshness.notice_sent",
          before: snapshot(active), after: { ...snapshot(active), kind: "quarter_notice", sentAt: AT } }],
      } },
      [`GET ${FRESHNESS}/history?offset=25&limit=25`]: { body: {
        total: 26,
        items: [{ id: uuid(202), actorId: MANUFACTURER.user.id, at: AT, action: "profile.update.confirmation",
          before: snapshot(active), after: snapshot(active) }],
      } },
    });
    const { user } = renderRoute("/profile", { locale });
    const translation = messages.profileFreshness;
    const card = within(await screen.findByRole("region", { name: translation.title }));
    await card.findByText(translation.readOnly);
    expect(card.getByText(translation.responseDue).nextElementSibling?.textContent).toMatch(date);
    expect(card.queryByRole("button", { name: translation.confirmProfile })).toBeNull();
    await user.click(card.getByRole("button", { name: translation.showHistory }));
    const log = within(card.getByRole("region", { name: translation.history }));
    await log.findByText(translation.historyNotice.quarter_notice);
    await user.click(log.getByRole("button", { name: translation.historyNext }));
    await log.findByText(translation.historyProfileConfirmed);
    expect(log.queryByText(translation.historyNotice.quarter_notice)).toBeNull();
    expect(log.getByRole<HTMLButtonElement>("button", { name: translation.historyNext }).disabled).toBe(true);
  });
}
