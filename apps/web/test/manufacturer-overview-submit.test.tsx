import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SECTION_KINDS, type ManufacturerPortal, type ProfileSubmitInput } from "@imbc/contracts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { stubApi } from "./support/api";
import { mockSmallScreen } from "./support/media";
import { overview } from "./support/profile-fixtures";
import { renderRoute } from "./support/render";

const accountId = "00000000-0000-4000-8000-000000000001",
  organizationId = "00000000-0000-4000-8000-000000000002",
  profileId = "00000000-0000-4000-8000-000000000003",
  assignmentId = "00000000-0000-4000-8000-000000000004";
const portal: ManufacturerPortal = {
  accountId, organizationId, profileId, organizationName: "Synthetic Works", bin: null, lifecycle: "draft",
  published: false, visibleToOperators: false, expanded: false, currentNdaAccepted: false, tier: null, surveyed: false,
  agarProgramme: null, lastConfirmedAt: null, updatedAt: "2026-11-01T07:00:00.000Z", submittedAt: null, verifiedAt: null,
  asOfDate: "2026-11-02", certificates: [], remarks: [], history: [],
};
const rev = (i: number) => `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`;
const sections = (incomplete: string[] = []) =>
  overview({
    profileId,
    profileStatus: "draft",
    completenessPct: incomplete.length ? 60 : 100,
    sections: SECTION_KINDS.map((kind, i) => ({
      kind, available: true, profileStatus: "draft", revisionId: rev(i), revisionState: "working",
      revisionOrigin: "manufacturer", editVersion: 2, savedAt: null, readOnly: false, hasWorkingChanges: false,
      completeness: { percent: incomplete.includes(kind) ? 50 : 100, missing: incomplete.includes(kind) ? [{ path: "field", code: "required" }] : [] },
    })),
  });

function stub(view: ManufacturerPortal, incomplete: string[] = [], submit?: (body: ProfileSubmitInput) => Response) {
  const sent: ProfileSubmitInput[] = [];
  let current = view;
  const api = stubApi({
    "GET /api/auth/me": {
      body: {
        user: { id: accountId, organizationId, role: "manufacturer", organizationType: "manufacturer", locale: "ru", email: "synthetic@qa.local" },
        gates: { mfa: true, responsibility: true }, manufacturerProfilePublished: false, manufacturerExtendedAccess: false,
      },
    },
    "GET /api/v1/profiles/own/portal": () => Response.json(current),
    "GET /api/v1/profiles/own/sections": () => Response.json(sections(incomplete)),
    "GET /api/v1/inquiries/badge": { body: { unreadRepliedCount: 0 } },
    "POST /api/v1/profiles/own/submit": (_url, init) => {
      const body: ProfileSubmitInput = JSON.parse(String(init?.body));
      sent.push(body);
      if (submit) return submit(body);
      current = { ...current, lifecycle: "under_review", submittedAt: "2026-11-02T09:00:00.000Z" };
      return Response.json({
        profileId, profileStatus: "submitted", assignmentId, receivedAt: "2026-11-02T09:00:00Z", mode: "initial",
        sections: body.expectedSections.map(({ kind, revisionId }) => ({ kind, revisionId, reviewRequired: true, retainedDecisionId: null })),
      });
    },
  });
  return { api, sent };
}
const dialog = () => document.querySelector("section.final-dialog") as HTMLElement;

describe("MAN-41, MAN-42 · «Отправить на проверку IMBC» opens on the Overview, as in the prototype", () => {
  it("confirms accuracy in a window on the Overview and sends the saved section versions", async () => {
    mockSmallScreen(false);
    const { sent } = stub(portal);
    renderRoute("/manufacturer/overview", { locale: "ru" });
    const m = ru.manufacturerPortal.submission;
    const button = await screen.findByRole("button", { name: ru.manufacturerPortal.submitTitle });
    // No link to the profile page any more (prototype `manufacturer-submit`).
    expect(screen.queryByRole("link", { name: ru.manufacturerPortal.submitTitle })).toBeNull();
    fireEvent.click(button);
    const panel = dialog();
    expect(within(panel).getByRole("heading", { name: ru.manufacturerPortal.submitTitle })).toBeTruthy();
    expect(within(panel).getByText(m.profileDescription)).toBeTruthy();
    const box = within(panel).getByRole("checkbox", { name: m.accuracy }) as HTMLInputElement;
    expect(box.required).toBe(true);
    expect(within(panel).getByRole("button", { name: m.cancel })).toBeTruthy();
    // Unchecked: the form is invalid and nothing is sent.
    fireEvent.submit(panel.querySelector("form")!);
    expect(sent).toHaveLength(0);
    fireEvent.click(box);
    fireEvent.click(within(panel).getByRole("button", { name: m.submit }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.accuracyConfirmed).toBe(true);
    expect(sent[0]!.expectedSections.map((s) => s.revisionId)).toEqual(SECTION_KINDS.map((_, i) => rev(i)));
    await waitFor(() => expect(within(document.getElementById("sonner-toast")!).getByText(m.submitted)).toBeTruthy());
    expect(document.querySelector("section.final-dialog")).toBeNull();
    // The Overview refreshes into «На проверке IMBC» without the submit button.
    expect(await screen.findAllByText(ru.manufacturerPortal.state.under_review)).not.toHaveLength(0);
    await waitFor(() => expect(screen.queryByRole("button", { name: ru.manufacturerPortal.submitTitle })).toBeNull());
  });

  it("lists the incomplete required sections with links instead of the confirmation", async () => {
    mockSmallScreen(false);
    const { sent } = stub(portal, ["contacts", "products", "production"]);
    renderRoute("/manufacturer/overview", { locale: "en" });
    const m = en.manufacturerPortal.submission;
    fireEvent.click(await screen.findByRole("button", { name: en.manufacturerPortal.submitTitle }));
    const panel = dialog();
    expect(within(panel).getByRole("heading", { name: m.missingTitle })).toBeTruthy();
    expect(within(panel).getByText(m.missingDescription)).toBeTruthy();
    expect(within(panel).queryByRole("checkbox")).toBeNull();
    const links = within(panel).getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      [en.profileEditor.sections.contacts + " (1)", "/profile/contacts"],
      [en.profileEditor.sections.products + " (1)", "/profile/products"],
      [en.profileEditor.sections.production + " (1)", "/profile/production"],
    ]);
    expect(within(panel).getByRole("button", { name: m.close })).toBeTruthy();
    expect(sent).toHaveLength(0);
  });

  it("a returned profile without open remarks resubmits from the Overview; a published one describes the changes", async () => {
    mockSmallScreen(false);
    stub({ ...portal, lifecycle: "needs_revision", published: true, visibleToOperators: true });
    renderRoute("/manufacturer/overview", { locale: "en" });
    const m = en.manufacturerPortal.submission;
    fireEvent.click(await screen.findByRole("button", { name: en.manufacturerPortal.resubmit }));
    const panel = dialog();
    expect(within(panel).getByRole("heading", { name: en.manufacturerPortal.resubmit })).toBeTruthy();
    expect(within(panel).getByText(m.changesDescription)).toBeTruthy();
  });

  it("«no changes» from the server closes the window with the prototype's info toast", async () => {
    mockSmallScreen(false);
    stub({ ...portal, lifecycle: "needs_revision", published: true }, [], () =>
      Response.json({ code: "profile_no_changes" }, { status: 409 }),
    );
    renderRoute("/manufacturer/overview", { locale: "en" });
    const m = en.manufacturerPortal.submission;
    fireEvent.click(await screen.findByRole("button", { name: en.manufacturerPortal.resubmit }));
    fireEvent.click(within(dialog()).getByRole("checkbox", { name: m.accuracy }));
    fireEvent.click(within(dialog()).getByRole("button", { name: m.submit }));
    await waitFor(() => expect(within(document.getElementById("sonner-toast")!).getByText(m.noChanges)).toBeTruthy());
    expect(document.querySelector("section.final-dialog")).toBeNull();
  });

  it("a refused submission keeps the window open with the reason", async () => {
    mockSmallScreen(false);
    stub(portal, [], () => Response.json({ code: "submission_graph_invalid" }, { status: 422 }));
    renderRoute("/manufacturer/overview", { locale: "en" });
    const m = en.manufacturerPortal.submission;
    fireEvent.click(await screen.findByRole("button", { name: en.manufacturerPortal.submitTitle }));
    fireEvent.click(within(dialog()).getByRole("checkbox", { name: m.accuracy }));
    fireEvent.click(within(dialog()).getByRole("button", { name: m.submit }));
    expect(await within(dialog()).findByRole("alert")).toHaveProperty(
      "textContent",
      en.profileSubmission.errors.submission_graph_invalid,
    );
    expect((within(dialog()).getByRole("button", { name: m.submit }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("phones get no submit action, as in the prototype", async () => {
    mockSmallScreen(true);
    stub(portal);
    renderRoute("/manufacturer/overview", { locale: "en" });
    await screen.findByRole("heading", { name: "Synthetic Works" });
    expect(screen.queryByRole("button", { name: en.manufacturerPortal.submitTitle })).toBeNull();
  });
});
