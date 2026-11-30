import { SECTION_KINDS, profileOwnReviewDetailsSchema } from "@imbc/contracts";
import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProfileReviewDetails } from "@/features/profile/review-details";
import en from "../messages/en.json";
import { MANUFACTURER, ownProfile, overview, uuid } from "./support/profile-fixtures";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";
describe("Astra retained private data after actual endpoint refusal", () => {
  it("review history stops showing retained section decisions after403", async () => {
    let denied = false;
    const data = profileOwnReviewDetailsSchema.parse({
      profileId: uuid(10),
      assignment: {
        id: uuid(900),
        receivedAt: "2026-11-14T10:00:00Z",
        closedAt: "2026-11-15T10:00:00Z",
        expertId: uuid(901),
      },
      sections: SECTION_KINDS.map((kind) => ({
        kind,
        currentRevisionId: kind === "personnel" ? uuid(20) : null,
        reviewedRevisionId: kind === "personnel" ? uuid(20) : null,
        reviewRequired: kind === "personnel" ? true : null,
        appliesToCurrentRevision: kind === "personnel",
        decision:
          kind === "personnel"
            ? {
                id: uuid(800),
                outcome: "rejected",
                comment: "Private historic rejection",
                decidedAt: "2026-11-15T10:00:00Z",
              }
            : null,
        items: [],
      })),
    });
    stubApi({
      "GET /api/auth/me": { body: MANUFACTURER },
      "GET /api/v1/profiles/own/review": () =>
        denied ? Response.json({ status: 403, code: "forbidden" }, { status: 403 }) : Response.json(data),
    });
    function Page() {
      return <ProfileReviewDetails kind="personnel" returned />;
    }
    const { queryClient } = renderRoute("/probe", { locale: "en", routes: [{ path: "/probe", Component: Page }] });
    await screen.findByText("Private historic rejection");
    denied = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["profile", "review"] });
    });
    await screen.findByText(en.profileReviewHistory.error);
    await waitFor(() => expect(screen.queryByText("Private historic rejection")).toBeNull());
  });
  it("profile overview hides retained company facts after fresh own-profile403", async () => {
    let denied = false;
    const old = ownProfile({ organizationName: "Private original company" });
    stubApi({
      "GET /api/auth/me": { body: MANUFACTURER },
      "GET /api/v1/profiles/own": () =>
        denied ? Response.json({ status: 403, code: "forbidden" }, { status: 403 }) : Response.json(old),
      "GET /api/v1/profiles/own/sections": { body: overview() },
      "GET /api/v1/profiles/own/submission": {
        body: { profileId: old.profileId, profileStatus: old.status, activeAssignmentId: null, hasUnsubmittedChanges: true },
      },
    });
    const { queryClient } = renderRoute("/profile", { locale: "en" });
    // MFR-02: the profile page has no separate company summary; the retained workspace (rail, completeness) is what must go.
    await screen.findByRole("navigation", { name: en.manufacturerProfileWorkspace.sections });
    denied = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["profile", "own"] });
    });
    await waitFor(() => expect(screen.queryByRole("navigation", { name: en.manufacturerProfileWorkspace.sections })).toBeNull());
    expect(screen.queryByText(old.organizationName)).toBeNull();
  });
});
