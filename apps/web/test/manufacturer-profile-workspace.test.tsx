import { SECTION_KINDS, type SectionKind } from "@imbc/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import { stubApi, type ApiReply } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { contactsSection, draftSectionMeta, MANUFACTURER, mainSection, overview, ownProfile, uuid } from "./support/profile-fixtures";
import { renderRoute } from "./support/render";

const root = "/api/v1/profiles/own",
  w = en.manufacturerProfileWorkspace;
const validators = { items: [], total: 0, page: 1, pageSize: 100 };
const emptyData: Record<SectionKind, unknown> = {
  main_information: mainSection().data,
  contacts: contactsSection().data,
  personnel: {
    editable: {
      managersCount: 3,
      engineersCount: 4,
      productionWorkersCount: 8,
      nonresidentCount: 2,
      organisationChartIds: [],
      cvFileIds: [],
    },
    totalHeadcount: 15,
    organisationCharts: [],
    cvs: [],
  },
  certificates: { editable: { certificates: [] }, certificates: [], requiredTypes: [] },
  documents: { editable: { documents: [] }, documents: [], requiredTypes: [] },
  products: {
    editable: { products: [], unifiedRegisterExtractId: null },
    lines: [],
    extract: null,
    selectedReferences: { commodityTypes: [], tnVed: [], kpved: [], units: [] },
    relatedChoices: { sites: [], productCertificates: [] },
  },
  production: {
    editable: {
      areaSqm: null,
      workshopCount: null,
      utilisationPercent: null,
      processEntryIds: [],
      photoIds: [],
      equipment: [],
    },
    photos: [],
    equipmentPhotos: [],
    selectedReferences: { processes: [], equipmentTypes: [] },
    productChoices: [],
  },
};
function fixture(
  lifecycle: "draft" | "pending_changes" | "under_review" | "needs_revision" = "draft",
  portal: Record<string, unknown> = {},
) {
  const o = overview({ profileStatus: "draft", completenessPct: 100 }),
    p = ownProfile({ status: "draft", verifiedAt: null, tier: null, updateStatus: null });
  o.sections = SECTION_KINDS.map((kind, index) => ({
    ...draftSectionMeta(kind),
    revisionId: uuid(500 + index),
    revisionState: lifecycle === "under_review" ? "submitted" : "working",
    completeness: { percent: kind === "production" ? 0 : 100, missing: [] },
  }));
  const records: Record<string, ApiReply> = {
    "GET /api/auth/me": { body: MANUFACTURER },
    [`GET ${root}`]: { body: p },
    [`GET ${root}/sections`]: { body: o },
    [`GET ${root}/submission`]: {
      body: { profileId: p.profileId, profileStatus: "draft", activeAssignmentId: null, hasUnsubmittedChanges: false },
    },
    [`GET ${root}/portal`]: {
      body: {
        accountId: MANUFACTURER.user.id,
        organizationId: MANUFACTURER.user.organizationId,
        profileId: p.profileId,
        organizationName: p.organizationName,
        bin: p.bin,
        lifecycle,
        published: lifecycle === "pending_changes",
        visibleToOperators: lifecycle === "pending_changes",
        expanded: lifecycle === "pending_changes",
        currentNdaAccepted: true,
        tier: null,
        surveyed: false,
        agarProgramme: null,
        lastConfirmedAt: null,
        updatedAt: "2026-11-26T12:00:00Z",
        submittedAt: null,
        verifiedAt: null,
        asOfDate: "2026-11-26",
        certificates: [],
        remarks: [],
        history: [],
        ...portal,
      },
    },
  };
  for (const meta of o.sections)
    records[`GET ${root}/sections/${meta.kind}`] = { body: { ...meta, data: emptyData[meta.kind] } };
  for (const kind of [
    "contact_role",
    "region",
    "certificate_type",
    "document_type",
    "production_process",
    "equipment_type",
  ])
    records[`GET /api/v1/dictionaries/${kind}/choices`] = { body: validators };
  return stubApi(records);
}
describe("MFR-02 real section workspace", () => {
  it.each(SECTION_KINDS)("exposes read-only %s and all seven links on a phone", async (kind) => {
    mockSmallScreen(true);
    const requests = fixture();
    renderRoute("/profile/" + kind.replaceAll("_", "-"), { locale: "en" });
    const article = await screen.findByRole("article", { name: en.profileEditor.sections[kind] });
    // MFR-02: the read view is the prototype's cards of properties, not a disabled form.
    await waitFor(() => expect(article.querySelector("[data-profile-view]")).not.toBeNull());
    const nav = screen.getByRole("navigation", { name: w.sections });
    expect(within(nav).getAllByRole("link")).toHaveLength(7);
    expect(nav.querySelector("[aria-current=location]")?.getAttribute("href")).toBe(
      "/profile/" + kind.replaceAll("_", "-"),
    );
    expect(await screen.findByText(w.mobile)).toBeTruthy();
    expect(screen.getByRole("link", { name: w.previewDraft }).getAttribute("href")).toBe("/manufacturer/preview");
    expect(
      article.querySelector(
        "input:not([disabled]):not([readonly]):not([type=hidden]),textarea:not([readonly]):not([disabled])",
      ),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: en.profileSubmission.send })).toBeNull();
    expect(screen.queryByRole("button", { name: en.profileEditor.save })).toBeNull();
    expect(article.querySelector("form")).toBeNull();
    expect(requests.mock.calls.filter(([, i]) => i?.method && i.method !== "GET")).toHaveLength(0);
  });
  it.each(["pending_changes", "under_review"] as const)(
    "never offers edits for an independently locked %s stage even if an old section DTO says writable",
    async (stage) => {
      const req = fixture(stage);
      renderRoute("/profile", { locale: "en" });
      await screen.findByText(stage === "pending_changes" ? w.pending : w.waiting);
      if (stage === "under_review") {
        const sidebar = screen.getByRole("navigation", { name: w.sections });
        expect(sidebar.querySelector('[data-state="attention"]')).toBeNull();
        expect(within(sidebar).getByRole("link", { name: `${en.profileEditor.sections.contacts}, ${w.complete}` })).toBeTruthy();
        expect(within(sidebar).getByRole("link", { name: `${en.profileEditor.sections.production}, ${w.incomplete}` })).toBeTruthy();
      }
      const article = screen.getByRole("article", { name: en.profileEditor.sections.main_information });
      // MFR-02: the read view is the prototype's cards of properties, not a disabled form.
    await waitFor(() => expect(article.querySelector("[data-profile-view]")).not.toBeNull());
      expect(screen.queryByRole("button", { name: en.profileEditor.save })).toBeNull();
      expect(
        article.querySelector(
          "input:not([disabled]):not([readonly]):not([type=hidden]),textarea:not([readonly]):not([disabled])",
        ),
      ).toBeNull();
      expect(article.querySelector("form")).toBeNull();
      expect(req.mock.calls.filter(([, i]) => i?.method && i.method !== "GET")).toHaveLength(0);
    },
  );
  it("uses six mandatory sections, blocks sending unsaved branding and closes an open confirmation on resize", async () => {
    const media = mockSmallScreen(false),
      req = fixture(),
      { user } = renderRoute("/profile", { locale: "en" });
    const description = await screen.findByRole("textbox", { name: w.description });
    const send = screen.getByRole("button", { name: en.profileSubmission.send }) as HTMLButtonElement;
    expect(await screen.findByText("6 of 7 sections complete")).toBeTruthy();
    expect(send.disabled).toBe(false);
    await user.type(description, "Private local text");
    expect(send.disabled).toBe(true);
    expect(screen.getByText(w.localEdits)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: en.profileEditor.cancel }));
    expect(send.disabled).toBe(false);
    await user.click(send);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    media.set(true);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("button", { name: en.profileSubmission.send })).toBeNull();
    expect(req.mock.calls.filter(([, i]) => i?.method && i.method !== "GET")).toHaveLength(0);
  });
  it("REV-06/REV-08: returned sections are marked in the navigation with their remark count; no shared notice above the section", async () => {
    mockSmallScreen(false);
    fixture("needs_revision", {
      remarks: [
        { kind: "contacts", comment: "Add the sales director's phone" },
        { kind: "documents", comment: null },
      ],
    });
    renderRoute("/profile/contacts", { locale: "en" });
    // `navLink` прототипа (PP:560): состояние attention, значок предупреждения и число замечаний у раздела.
    const nav = await screen.findByRole("navigation", { name: w.sections });
    const contacts = await within(nav).findByRole("link", { name: `${en.profileEditor.sections.contacts}, ${w.remarks.replace("{count}", "1")}` });
    expect(contacts.getAttribute("href")).toBe("/profile/contacts");
    expect(contacts.getAttribute("data-state")).toBe("attention");
    expect(contacts.querySelector("small")?.textContent).toBe("1");
    const documents = within(nav).getByRole("link", { name: `${en.profileEditor.sections.documents}, ${w.remarks.replace("{count}", "1")}` });
    expect(documents.getAttribute("data-state")).toBe("attention");
    const personnel = within(nav).getByRole("link", { name: new RegExp(`^${en.profileEditor.sections.personnel}, `) });
    expect(personnel.getAttribute("data-state")).not.toBe("attention");
    expect(personnel.querySelector("small")).toBeNull();
    // REV-06: замечания — в самом разделе (`reviewBanner`), общей плашки «Профиль возвращён» над разделом нет.
    expect(screen.queryByRole("region", { name: w.returnedTitle })).toBeNull();
    expect(screen.queryByText(w.returnedWithRemarks)).toBeNull();
    expect(screen.queryByText(w.returned)).toBeNull();
  });
});
