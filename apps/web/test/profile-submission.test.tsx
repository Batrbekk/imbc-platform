import { SECTION_KINDS, type ProfileSubmissionState, type ProfileSubmitInput } from "@imbc/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { stubApi, type ApiReply } from "./support/api";
import { MANUFACTURER, contactsSection, overview, ownProfile, uuid } from "./support/profile-fixtures";
import { renderRoute } from "./support/render";

function fixture(replies: Record<string, ApiReply> = {}, initial: Partial<ProfileSubmissionState> = {}) {
  let state: ProfileSubmissionState = {
    profileId: uuid(10),
    profileStatus: "draft",
    activeAssignmentId: null,
    hasUnsubmittedChanges: false,
    ...initial,
  };
  let vectorVersion = 3;
  const sent: ProfileSubmitInput[] = [];
  const unlocks: unknown[] = [];
  const assignmentId = uuid(900);
  const currentOverview = () =>
    overview({
      profileStatus: state.profileStatus,
      readOnly: state.activeAssignmentId !== null,
      completenessPct: 100,
      hasPendingChanges: state.profileStatus === "verified" && Boolean(state.activeAssignmentId),
      sections: SECTION_KINDS.map((kind, index) => ({
        ...overview().sections[index],
        kind,
        available: true,
        profileStatus: state.profileStatus,
        revisionId: uuid(20 + index),
        revisionState: state.activeAssignmentId
          ? state.profileStatus === "verified"
            ? "verified"
            : "submitted"
          : "working",
        editVersion: vectorVersion,
        readOnly: state.activeAssignmentId !== null,
        completeness: { percent: 100, missing: [] },
      })),
    });
  const requests = stubApi({
    "GET /api/auth/me": { body: MANUFACTURER },
    "GET /api/v1/profiles/own": () => Response.json(ownProfile({ status: state.profileStatus })),
    "GET /api/v1/profiles/own/sections": () => Response.json(currentOverview()),
    "GET /api/v1/profiles/own/submission": () => Response.json(state),
    "GET /api/v1/profiles/own/sections/contacts": () =>
      Response.json(
        contactsSection(undefined, {
          profileStatus: state.profileStatus,
          readOnly: state.activeAssignmentId !== null,
          revisionState: state.activeAssignmentId ? "verified" : "working",
        }),
      ),
    "GET /api/v1/dictionaries/contact_role/choices": { body: { items: [], total: 0, page: 1, pageSize: 100 } },
    "POST /api/v1/profiles/own/submit": (_url, init) => {
      const body: ProfileSubmitInput = JSON.parse(String(init?.body));
      sent.push(body);
      state = {
        ...state,
        profileStatus: state.profileStatus === "verified" ? "verified" : "submitted",
        activeAssignmentId: assignmentId,
        hasUnsubmittedChanges: false,
      };
      return Response.json({
        profileId: state.profileId,
        profileStatus: state.profileStatus,
        assignmentId,
        receivedAt: "2026-11-16T09:00:00Z",
        mode: state.profileStatus === "verified" ? "verified_changes" : "initial",
        sections: body.expectedSections.map(({ kind, revisionId }) => ({
          kind,
          revisionId,
          reviewRequired: state.profileStatus !== "verified",
          retainedDecisionId: state.profileStatus === "verified" ? uuid(950 + SECTION_KINDS.indexOf(kind)) : null,
        })),
      });
    },
    "POST /api/v1/profiles/own/unlock": (_url, init) => {
      unlocks.push(JSON.parse(String(init?.body)));
      state = {
        ...state,
        profileStatus: state.profileStatus === "verified" ? "verified" : "draft",
        activeAssignmentId: null,
        hasUnsubmittedChanges: state.profileStatus === "verified",
      };
      return Response.json({
        profileId: state.profileId,
        profileStatus: state.profileStatus,
        assignmentId,
        unlockedAt: "2026-11-16T09:10:00Z",
      });
    },
    ...replies,
  });
  return {
    requests,
    sent,
    unlocks,
    advance: () => {
      vectorVersion++;
    },
    state: () => state,
    finishReview: () => { state = { ...state, profileStatus: "returned", activeAssignmentId: null }; },
  };
}
const postBodies = (requests: ReturnType<typeof stubApi>, path = "submit") =>
  requests.mock.calls
    .filter(([url, init]) => String(url).endsWith(`/own/${path}`) && init?.method === "POST")
    .map(([, init]) => JSON.parse(String(init?.body)));

async function openSend(user: ReturnType<typeof renderRoute>["user"], name = en.profileSubmission.send) {
  await user.click(await screen.findByRole("button", { name }));
  return within(await screen.findByRole("dialog"));
}

describe("manufacturer Send and Unlock", () => {
  it("reflects an external review decision with passive scoped summaries and no new dialogue", async () => {
    const api = fixture({}, { profileStatus: "submitted", activeAssignmentId: uuid(900) });
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      renderRoute("/profile", { locale: "en" });
      await screen.findByRole("button", { name: en.profileSubmission.unlock }, {timeout:4_000});
      api.finishReview();
      vi.useFakeTimers();
      visible.mockReturnValue("visible");
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(100);
      });
      // REV-06: возврат виден по «Отправить повторно» и замечаниям в разделах (`reviewBanner`); плашка «На проверке» ушла,
      // общей плашки возврата над разделом нет (как в прототипе).
      expect(screen.queryByText(en.manufacturerProfileWorkspace.waiting)).toBeNull();
      expect(screen.queryByRole("region", { name: en.manufacturerProfileWorkspace.returnedTitle })).toBeNull();
      // P:576: a returned profile is sent again with «Resubmit».
      expect(screen.getByRole("button", { name: en.profileSubmission.resubmit })).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(20_000));
      const idleReads = api.requests.mock.calls.filter(([url, init]) =>
        String(url).startsWith("/api/v1/") && new Headers(init?.headers).get("x-imbc-passive-read") === "1",
      ).map(([url]) => String(url));
      // The mailbox header reads a separate count; no inbox rows or messages are fetched.
      expect(idleReads.filter(path=>path==="/api/v1/inquiries/badge").length).toBeGreaterThan(0);
      expect(idleReads).toContain("/api/v1/notifications/feed?limit=12&offset=0&lang=en");
      expect(idleReads.filter(path=>path!=="/api/v1/inquiries/badge"&&path!=="/api/v1/notifications/feed?limit=12&offset=0&lang=en")).toEqual([
        "/api/v1/profiles/own/submission", "/api/v1/profiles/own/sections/main_information", "/api/v1/profiles/own", "/api/v1/profiles/own/sections",
      ]);
      expect(api.sent).toHaveLength(0);
      expect(api.unlocks).toHaveLength(0);
    } finally {
      visible.mockRestore();
      vi.useRealTimers();
    }
  });
  it.each([
    ["en", en],
    ["ru", ru],
    ["kk", kk],
  ] as const)("requires a fresh manual accuracy confirmation in %s", async (locale, messages) => {
    const api = fixture();
    const { user } = renderRoute("/profile", { locale });
    let dialog = await openSend(user, messages.profileSubmission.send);
    expect(
      (dialog.getByRole("button", { name: messages.profileSubmission.confirmSend }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await user.click(dialog.getByRole("checkbox", { name: messages.profileSubmission.accuracy }));
    await user.click(dialog.getByRole("button", { name: messages.profileSubmission.cancel }));
    dialog = await openSend(user, messages.profileSubmission.send);
    expect(
      String((dialog.getByRole("checkbox", { name: messages.profileSubmission.accuracy }) as HTMLInputElement).checked),
    ).toBe("false");
    await user.click(dialog.getByRole("checkbox"));
    await user.click(dialog.getByRole("button", { name: messages.profileSubmission.confirmSend }));
    await screen.findByText(messages.profileSubmission.sent);
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0].accuracyConfirmed).toBe(true);
    expect(api.sent[0].expectedSections).toEqual(
      SECTION_KINDS.map((kind, index) => ({ kind, revisionId: uuid(20 + index), editVersion: 3 })),
    );
    expect(
      ((await screen.findByRole("button", { name: messages.profileSubmission.unlock })) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.queryByText(api.sent[0].operationKey)).toBeNull();
  });

  it("retries the exact request after an ambiguous network failure", async () => {
    let count = 0;
    const api = fixture({
      "POST /api/v1/profiles/own/submit": (_url, init) => {
        if (++count === 1) return Promise.reject(new TypeError("network secret"));
        const body: ProfileSubmitInput = JSON.parse(String(init?.body));
        return Response.json({
          profileId: uuid(10),
          profileStatus: "submitted",
          assignmentId: uuid(900),
          receivedAt: "2026-11-16T09:00:00Z",
          mode: "initial",
          sections: body.expectedSections.map(({ kind, revisionId }) => ({
            kind,
            revisionId,
            reviewRequired: true,
            retainedDecisionId: null,
          })),
        });
      },
    });
    const { user } = renderRoute("/profile", { locale: "en" });
    const dialog = await openSend(user);
    await user.click(dialog.getByRole("checkbox"));
    await user.click(dialog.getByRole("button", { name: en.profileSubmission.confirmSend }));
    await screen.findByText(en.profileSubmission.errors.network);
    api.advance();
    await user.click(dialog.getByRole("button", { name: en.profileSubmission.retry }));
    await screen.findByText(en.profileSubmission.sent);
    expect(postBodies(api.requests)).toHaveLength(2);
    expect(postBodies(api.requests)[1]).toEqual(postBodies(api.requests)[0]);
    expect(screen.queryByText("network secret")).toBeNull();
  });

  it("stale conflict requires explicit rereading and new confirmation", async () => {
    const api = fixture({
      "POST /api/v1/profiles/own/submit": () =>
        Response.json({ code: "section_changed", title: "private metadata" }, { status: 409 }),
    });
    const { user } = renderRoute("/profile", { locale: "en" });
    let dialog = await openSend(user);
    await user.click(dialog.getByRole("checkbox"));
    await user.click(dialog.getByRole("button", { name: en.profileSubmission.confirmSend }));
    await screen.findByText(en.profileSubmission.errors.stale);
    expect((dialog.getByRole("button", { name: en.profileSubmission.confirmSend }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    const old = postBodies(api.requests)[0];
    api.advance();
    await user.click(dialog.getByRole("button", { name: en.profileSubmission.reload }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    dialog = await openSend(user);
    expect(String((dialog.getByRole("checkbox") as HTMLInputElement).checked)).toBe("false");
    await user.click(dialog.getByRole("checkbox"));
    await user.click(dialog.getByRole("button", { name: en.profileSubmission.confirmSend }));
    await waitFor(() => expect(postBodies(api.requests)).toHaveLength(2));
    expect(postBodies(api.requests)[1].operationKey).not.toBe(old.operationKey);
    expect(
      postBodies(api.requests)[1].expectedSections.every(
        (section: { editVersion: number }) => section.editVersion === 4,
      ),
    ).toBe(true);
    expect(screen.queryByText("private metadata")).toBeNull();
  });

  it.each(["cancel", "escape"] as const)(
    "keeps the stale barrier after %s until explicit rereading succeeds",
    async (dismiss) => {
      const api = fixture({
        "POST /api/v1/profiles/own/submit": () => Response.json({ code: "section_changed" }, { status: 409 }),
      });
      const { user } = renderRoute("/profile", { locale: "en" });
      let dialog = await openSend(user);
      await user.click(dialog.getByRole("checkbox"));
      await user.click(dialog.getByRole("button", { name: en.profileSubmission.confirmSend }));
      await screen.findByText(en.profileSubmission.errors.stale);
      if (dismiss === "cancel") await user.click(dialog.getByRole("button", { name: en.profileSubmission.cancel }));
      else await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const send = screen.getByRole("button", { name: en.profileSubmission.send });
      expect((send as HTMLButtonElement).disabled).toBe(true);
      await user.click(send);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(postBodies(api.requests)).toHaveLength(1);
      api.advance();
      await user.click(screen.getByRole("button", { name: en.profileSubmission.reload }));
      await waitFor(() =>
        expect((screen.getByRole("button", { name: en.profileSubmission.send }) as HTMLButtonElement).disabled).toBe(
          false,
        ),
      );
      dialog = await openSend(user);
      expect(String((dialog.getByRole("checkbox") as HTMLInputElement).checked)).toBe("false");
      await user.click(dialog.getByRole("checkbox"));
      await user.click(dialog.getByRole("button", { name: en.profileSubmission.confirmSend }));
      await waitFor(() => expect(postBodies(api.requests)).toHaveLength(2));
      expect(postBodies(api.requests)[1].operationKey).not.toBe(postBodies(api.requests)[0].operationKey);
      expect(
        postBodies(api.requests)[1].expectedSections.every(
          (section: { editVersion: number }) => section.editVersion === 4,
        ),
      ).toBe(true);
    },
  );

  it("keeps the stale barrier when rereading fails until all saved data can be loaded", async () => {
    let reads = 0;
    const fresh = overview({
      profileStatus: "draft",
      completenessPct: 100,
      sections: SECTION_KINDS.map((kind, index) => ({
        ...overview().sections[index],
        kind,
        available: true,
        profileStatus: "draft",
        revisionId: uuid(20 + index),
        revisionState: "working",
        editVersion: 4,
        completeness: { percent: 100, missing: [] },
      })),
    });
    const api = fixture({
      "GET /api/v1/profiles/own/sections": () => {
        if (++reads === 2) return Promise.reject(new TypeError("offline during reload"));
        return Response.json({
          ...fresh,
          sections: fresh.sections.map((section) => ({ ...section, editVersion: reads === 1 ? 3 : 4 })),
        });
      },
      "POST /api/v1/profiles/own/submit": () => Response.json({ code: "section_changed" }, { status: 409 }),
    });
    const { user } = renderRoute("/profile", { locale: "en" });
    let dialog = await openSend(user);
    await user.click(dialog.getByRole("checkbox"));
    await user.click(dialog.getByRole("button", { name: en.profileSubmission.confirmSend }));
    await screen.findByText(en.profileSubmission.errors.stale);
    await user.click(dialog.getByRole("button", { name: en.profileSubmission.reload }));
    await screen.findByText(en.profileSubmission.reloadError);
    expect((screen.getByRole("button", { name: en.profileSubmission.send }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: en.profileSubmission.reload }));
    await waitFor(() =>
      expect((screen.getByRole("button", { name: en.profileSubmission.send }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    dialog = await openSend(user);
    expect(String((dialog.getByRole("checkbox") as HTMLInputElement).checked)).toBe("false");
    await user.click(dialog.getByRole("checkbox"));
    await user.click(dialog.getByRole("button", { name: en.profileSubmission.confirmSend }));
    await waitFor(() => expect(postBodies(api.requests)).toHaveLength(2));
    expect(
      postBodies(api.requests)[1].expectedSections.every(
        (section: { editVersion: number }) => section.editVersion === 4,
      ),
    ).toBe(true);
    expect(screen.queryByText("offline during reload")).toBeNull();
  });

  it("shows current new requirements by name and links to correction even at cached 100 percent", async () => {
    const typeId = uuid(700);
    fixture({
      "POST /api/v1/profiles/own/submit": () =>
        Response.json(
          {
            code: "profile_incomplete",
            title: "private",
            missing: [{ kind: "documents", path: `requiredTypes.${typeId}`, code: "required" }],
            requirements: [{ kind: "documents", requiredTypeIds: [typeId] }],
          },
          { status: 400 },
        ),
      "GET /api/v1/profiles/own/sections/documents/choices": {
        body: {
          requiredTypes: [
            {
              id: typeId,
              code: "new-required",
              names: { en: "New safety permit", ru: null, kk: null },
              customNameAllowed: false,
            },
          ],
        },
      },
    });
    const { user } = renderRoute("/profile", { locale: "en" });
    const dialog = await openSend(user);
    await user.click(dialog.getByRole("checkbox"));
    await user.click(dialog.getByRole("button", { name: en.profileSubmission.confirmSend }));
    await screen.findByText("New safety permit");
    expect(dialog.getByRole("link", { name: `${en.profileSubmission.goToFields}: ${en.profileEditor.sections.documents}` }).getAttribute("href")).toBe(
      "/profile/documents",
    );
    expect(screen.queryByText(typeId)).toBeNull();
    expect((dialog.getByRole("button", { name: en.profileSubmission.confirmSend }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("MAN-41: lists the missing fields by section before confirmation and holds the confirmation until 100 %", async () => {
    const missing: Partial<Record<(typeof SECTION_KINDS)[number], { path: string; code: string }[]>> = {
      main_information: [{ path: "companyPhone", code: "required" }],
      contacts: [
        { path: "contacts", code: "contacts_too_few" },
        { path: "contacts.0.phone", code: "required" },
      ],
      products: [{ path: "products.0.commodityTypeId", code: "required" }],
      documents: [{ path: "requiredTypes.0", code: "document_type_required" }],
      production: [{ path: "equipment", code: "required" }],
    };
    const incomplete = overview({
      completenessPct: 40,
      sections: SECTION_KINDS.map((kind, index) => ({
        ...overview().sections[index],
        kind,
        available: true,
        revisionId: uuid(20 + index),
        revisionState: "working" as const,
        editVersion: 3,
        completeness: { percent: missing[kind] ? 50 : 100, missing: missing[kind] ?? [] },
      })),
    });
    const api = fixture({
      "GET /api/v1/profiles/own/sections": () => Response.json(incomplete),
      "GET /api/v1/profiles/own/sections/documents/choices": {
        body: {
          requiredTypes: [
            { id: uuid(701), code: "charter", names: { en: "Company charter", ru: null, kk: null }, customNameAllowed: false },
          ],
        },
      },
    });
    const { user } = renderRoute("/profile", { locale: "en" });
    const s = en.profileSubmission;
    const send=await screen.findByRole("button",{name:s.send});
    expect(send.getAttribute("aria-disabled")).toBe("true");
    await user.click(send);
    expect(screen.queryByRole("dialog")).toBeNull();
    const notice = await screen.findByRole("alert", { name: s.incompleteTitle });
    expect(notice.closest("#sonner-toast")).toBeTruthy();
    const toggle = within(notice).getByRole("button", { name: s.missingTitle });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await user.click(toggle);
    expect(within(notice).queryByRole("list", { name: s.missingTitle })).toBeNull();
    await user.click(toggle);
    const list = await within(notice).findByRole("list", { name: s.missingTitle });
    for (const kind of ["main_information", "contacts", "products", "documents"] as const)
      expect(within(list).getByRole("link", { name: `${en.profileSubmission.goToFields}: ${en.profileEditor.sections[kind]}` }).getAttribute("href")).toBe(
        "/profile/" + kind.replaceAll("_", "-"),
      );
    expect(within(list).getByRole("link", { name: `${en.profileSubmission.goToFields}: ${en.profileEditor.sections.production}` })).toBeTruthy();
    expect(within(list).getByRole("link", { name: en.profileEditor.sections.production }).getAttribute("href")).toBe("/profile/production");
    expect(within(list).getByText(en.profileEditor.companyPhone)).toBeTruthy();
    expect(within(list).getByText(s.missing.contactsTooFew)).toBeTruthy();
    expect(within(list).getByText("Contact 1 — Phone")).toBeTruthy();
    expect(within(list).getByText(`Product 1 — ${en.profileProducts.type}`)).toBeTruthy();
    expect(await within(list).findByText("Required document: Company charter")).toBeTruthy();
    expect(postBodies(api.requests)).toHaveLength(0);
  });

  it("MAN-42: a refusal names the missing fields, not only the section", async () => {
    const api = fixture({
      "POST /api/v1/profiles/own/submit": () =>
        Response.json(
          {
            code: "profile_incomplete",
            title: "private",
            missing: [{ kind: "personnel", path: "organisationChartIds", code: "organisation_chart_required" }],
            requirements: [],
          },
          { status: 400 },
        ),
    });
    const { user } = renderRoute("/profile", { locale: "en" });
    const dialog = await openSend(user);
    const s = en.profileSubmission;
    expect(dialog.queryByText(s.missingBefore)).toBeNull();
    await user.click(dialog.getByRole("checkbox"));
    await user.click(dialog.getByRole("button", { name: s.confirmSend }));
    const refused = await dialog.findByRole("list", { name: s.missingTitle });
    expect(within(refused).getByRole("link", { name: `${en.profileSubmission.goToFields}: ${en.profileEditor.sections.personnel}` })).toBeTruthy();
    expect(within(refused).getByText(en.profilePersonnel.organisationCharts)).toBeTruthy();
    expect(postBodies(api.requests)).toHaveLength(1);
  });

  it("uses canonical active review even when retained revisions have no pending pointers, then allows retained C2 resubmit", async () => {
    const api = fixture({}, { profileStatus: "verified", activeAssignmentId: uuid(900), hasUnsubmittedChanges: false });
    const { user } = renderRoute("/profile", { locale: "en" });
    expect(
      ((await screen.findByRole("button", { name: en.profileSubmission.unlock })) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.queryByRole("button", { name: en.profileSubmission.send })).toBeNull();
    await user.click(screen.getByRole("button", { name: en.profileSubmission.unlock }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: en.profileSubmission.confirmUnlock }));
    await screen.findByText(en.profileSubmission.unlocked);
    expect(api.unlocks).toHaveLength(1);
    expect(api.unlocks[0]).toMatchObject({ expectedAssignmentId: uuid(900) });
    expect(
      ((await screen.findByRole("button", { name: en.profileSubmission.send })) as HTMLButtonElement).disabled,
    ).toBe(false);
    const send = await openSend(user, en.profileSubmission.send);
    await user.click(send.getByRole("checkbox"));
    await user.click(send.getByRole("button", { name: en.profileSubmission.confirmSend }));
    await screen.findByText(en.profileSubmission.sent);
    expect(api.sent[0].expectedSections.map((section) => section.revisionId)).toEqual(
      SECTION_KINDS.map((_kind, index) => uuid(20 + index)),
    );
    expect(
      ((await screen.findByRole("button", { name: en.profileSubmission.unlock })) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("keeps all retained active sections read only when opening an editor", async () => {
    fixture({}, { profileStatus: "verified", activeAssignmentId: uuid(900) });
    const {user}=renderRoute("/profile/contacts", { locale: "en" });
    // MFR-02 read view (PP:547): the contacts card lists rows; «View» opens read-only details.
    const card=await screen.findByRole("region",{name:en.profileEditor.sections.contacts});
    await user.click(within(card).getAllByRole("button")[0]);
    expect(screen.queryByRole("menuitem",{name:en.manufacturerProfileWorkspace.rowEdit})).toBeNull();
    await user.click(screen.getByRole("menuitem",{name:en.profileView.view}));
    const details=within(await screen.findByRole("dialog"));
    expect(details.getByText(en.profileView.contactName)).toBeTruthy();
    expect(details.queryAllByRole("textbox")).toHaveLength(0);
    expect(document.querySelector("#manufacturer-profile-active form")).toBeNull();
    expect(screen.queryByRole("button", { name: en.profileEditor.save })).toBeNull();
    expect(screen.queryByRole("button", { name: en.profileEditor.edit })).toBeNull();
  });
  it("does not issue a second Send or dismiss while the first request is in flight", async () => {
    let complete: ((response: Response) => void) | undefined;
    let request: ProfileSubmitInput | undefined;
    const api = fixture({
      "POST /api/v1/profiles/own/submit": (_url, init) => {
        request = JSON.parse(String(init?.body));
        return new Promise<Response>((resolve) => {
          complete = resolve;
        });
      },
    });
    const { user } = renderRoute("/profile", { locale: "en" });
    const dialog = await openSend(user);
    await user.click(dialog.getByRole("checkbox"));
    await user.dblClick(dialog.getByRole("button", { name: en.profileSubmission.confirmSend }));
    expect(postBodies(api.requests)).toHaveLength(1);
    expect((dialog.getByRole("button", { name: en.profileSubmission.processing }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeTruthy();
    complete!(
      Response.json({
        profileId: uuid(10),
        profileStatus: "submitted",
        assignmentId: uuid(900),
        receivedAt: "2026-11-16T09:00:00Z",
        mode: "initial",
        sections: request!.expectedSections.map(({ kind, revisionId }) => ({
          kind,
          revisionId,
          reviewRequired: true,
          retainedDecisionId: null,
        })),
      }),
    );
    await screen.findByText(en.profileSubmission.sent);
  });

  it("retries Unlock with the original assignment and operation after a network failure", async () => {
    let count = 0;
    const api = fixture(
      {
        "POST /api/v1/profiles/own/unlock": () => {
          if (++count === 1) return Promise.reject(new TypeError("offline"));
          return Response.json({
            profileId: uuid(10),
            profileStatus: "verified",
            assignmentId: uuid(900),
            unlockedAt: "2026-11-16T09:10:00Z",
          });
        },
      },
      { profileStatus: "verified", activeAssignmentId: uuid(900) },
    );
    const { user } = renderRoute("/profile", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.profileSubmission.unlock }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: en.profileSubmission.confirmUnlock }));
    await screen.findByText(en.profileSubmission.errors.network);
    await user.click(dialog.getByRole("button", { name: en.profileSubmission.retry }));
    await screen.findByText(en.profileSubmission.unlocked);
    expect(postBodies(api.requests, "unlock")).toHaveLength(2);
    expect(postBodies(api.requests, "unlock")[1]).toEqual(postBodies(api.requests, "unlock")[0]);
  });

  it("fails closed when the current review status has an invalid shape", async () => {
    const api = fixture({
      "GET /api/v1/profiles/own/submission": { body: { profileStatus: "verified", activeAssignmentId: null } },
    });
    renderRoute("/profile", { locale: "en" });
    await screen.findByText(en.profileSubmission.stateError);
    expect(screen.queryByRole("button", { name: en.profileSubmission.send })).toBeNull();
    expect(screen.queryByRole("button", { name: en.profileSubmission.unlock })).toBeNull();
    expect(postBodies(api.requests)).toHaveLength(0);
  });
});

describe("completed upload evidence errors on Send", () => {
  it.each([
    ["en", en, "file_content_unavailable", 409],
    ["ru", ru, "file_content_corrupt", 409],
    ["kk", kk, "storage_unavailable", 503],
  ] as const)(
    "shows %s %s safely and retries only the transient original intent",
    async (locale, messages, code, status) => {
      const api = fixture({
        "POST /api/v1/profiles/own/submit": {
          status,
          body: { status, code, detail: "Do not show private storage detail" },
        },
      });
      const { user } = renderRoute("/profile", { locale });
      const dialog = await openSend(user, messages.profileSubmission.send);
      await user.click(dialog.getByRole("checkbox", { name: messages.profileSubmission.accuracy }));
      await user.click(dialog.getByRole("button", { name: messages.profileSubmission.confirmSend }));
      await screen.findByText(messages.profileSubmission.errors[code]);
      expect(document.body.textContent).not.toContain("Do not show private storage detail");
      expect(document.body.textContent).not.toContain(code);
      const first = postBodies(api.requests)[0];
      if (status === 503) {
        await user.click(dialog.getByRole("button", { name: messages.profileSubmission.retry }));
        await waitFor(() => expect(postBodies(api.requests)).toHaveLength(2));
        expect(postBodies(api.requests)[1]).toEqual(first);
      } else {
        expect(postBodies(api.requests)).toHaveLength(1);
        // The portal panel leaves the page readable (no aria-hidden), so look inside the panel only.
        expect(dialog.queryByRole("button", { name: messages.profileSubmission.retry })).toBeNull();
      }
      expect(api.state().activeAssignmentId).toBeNull();
    },
  );
});
