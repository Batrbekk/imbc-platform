import { SECTION_KINDS, type ProfileOwnReviewDetails } from "@imbc/contracts";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import { stubApi } from "./support/api";
import { MANUFACTURER, mainSection, contactsSection, roleChoices, uuid } from "./support/profile-fixtures";
import { renderRoute } from "./support/render";

type ReviewItem = ProfileOwnReviewDetails["sections"][number]["items"][number];
function setup(
  appliesToCurrentRevision: boolean,
  selectedKind: "documents" | "certificates" = "documents",
  itemOverrides?: ReviewItem[],
  /** MAN-44: решения SME видны производителю только у профиля, возвращённого на доработку. */
  status: "verified" | "returned" = "verified",
  /** Текущая запись «Дополнительные документы» с тем же устойчивым идентификатором, что и отклонённая. */
  withRejectedRow = false,
) {
  const row = { identityId: uuid(851), documentTypeId: null, customName: "Expired permit", fileId: null };
  const type = {
    id: uuid(750),
    code: "old-required",
    names: { en: "Historical permit", ru: null, kk: null },
    customNameAllowed: false,
  };
  const newType = {
    ...type,
    id: uuid(751),
    code: "new-required",
    names: { en: "Current safety permit", ru: null, kk: null },
  };
  const decision = {
    id: uuid(800),
    outcome: "rejected" as const,
    comment: "Replace the expired certificate.",
    decidedAt: "2026-11-15T10:00:00Z",
  };
  return stubApi({
    "GET /api/auth/me": { body: MANUFACTURER },
    "GET /api/v1/profiles/own/submission": {
      body: { profileId: uuid(10), profileStatus: status, activeAssignmentId: null, hasUnsubmittedChanges: true },
    },
    [`GET /api/v1/profiles/own/sections/${selectedKind}`]: {
      body: {
        ...mainSection(),
        kind: selectedKind,
        profileStatus: status,
        revisionState: status === "returned" ? "rejected" : "verified",
        revisionId: uuid(20),
        data:
          selectedKind === "documents"
            ? {
                editable: { documents: withRejectedRow ? [row] : [] },
                documents: withRejectedRow ? [{ identityId: row.identityId, documentType: null, status: "missing", file: null }] : [],
                requiredTypes: [type],
                requirementSource: "submission_snapshot",
              }
            : {
                editable: { certificates: [] },
                certificates: [],
                requiredTypes: [type],
                requirementSource: "submission_snapshot",
              },
      },
    },
    "GET /api/v1/profiles/own/sections/documents/choices": { body: { requiredTypes: [newType] } },
    "GET /api/v1/dictionaries/document_type/choices": { body: { items: [], total: 0, page: 1, pageSize: 100 } },
    "GET /api/v1/profiles/own/review": {
      body: {
        profileId: uuid(10),
        assignment: {
          id: uuid(900),
          receivedAt: "2026-11-14T10:00:00Z",
          closedAt: "2026-11-15T10:00:00Z",
          expertId: uuid(901),
        },
        sections: SECTION_KINDS.map((kind) => ({
          kind,
          currentRevisionId: kind === selectedKind ? uuid(20) : null,
          reviewedRevisionId: kind === selectedKind ? uuid(appliesToCurrentRevision ? 20 : 19) : null,
          reviewRequired: kind === selectedKind ? true : null,
          appliesToCurrentRevision: kind === selectedKind && appliesToCurrentRevision,
          decision:
            kind === selectedKind
              ? { ...decision, outcome: "verified", comment: "Previously accepted section." }
              : null,
          items:
            kind === selectedKind
              ? (itemOverrides ?? [
                  {
                    subject: { kind: "document", documentId: uuid(850) },
                    stableIdentityId: uuid(851),
                    fileObjectId: null,
                    label: {
                      kind: "document",
                      positionInList: 4,
                      type: { code: type.code, names: type.names },
                      customName: "Expired permit",
                    },
                    decision,
                  },
                ])
              : [],
        })),
      },
    },
  });
}
describe("historical review context and current editing requirements", () => {
  it.each([true,false])("returns an ordinal contact remark next to the exact reviewed row only: %s",async(sameRevision)=>{
    const contacts=contactsSection(undefined,{profileStatus:"returned"});
    stubApi({
      "GET /api/auth/me":{body:MANUFACTURER},
      "GET /api/v1/profiles/own/sections/contacts":{body:contacts},
      "GET /api/v1/profiles/own/submission":{body:{profileId:uuid(10),profileStatus:"returned",activeAssignmentId:null,hasUnsubmittedChanges:false}},
      "GET /api/v1/dictionaries/contact_role/choices":{body:roleChoices},
      "GET /api/v1/profiles/own/review":{body:{profileId:uuid(10),assignment:{id:uuid(900),receivedAt:"2026-11-14T10:00:00Z",closedAt:"2026-11-15T10:00:00Z",expertId:uuid(901)},sections:SECTION_KINDS.map(kind=>({
        kind,currentRevisionId:kind==="contacts"?contacts.revisionId:null,reviewedRevisionId:kind==="contacts"?sameRevision?contacts.revisionId:uuid(19):null,reviewRequired:kind==="contacts"?true:null,appliesToCurrentRevision:kind==="contacts"&&sameRevision,items:[],decision:kind==="contacts"?{id:uuid(25),outcome:"rejected",comment:"Please correct the contacts.",decidedAt:"2026-11-15T10:00:00Z",fieldRemarks:[{path:"contacts.1.email",text:"Replace the second email"}]}:null
      }))}}
    });
    const {user}=renderRoute("/profile/contacts",{locale:"en"});
    await screen.findByText("Please correct the contacts.", {}, {timeout:5000});
    const inline=document.querySelector('[data-review-field="contacts.1.email"]');
    if(sameRevision){
      expect(inline?.textContent).toContain("Replace the second email");
      const row = inline!.closest("tr")!;
      expect(row.dataset.manufacturerProfileRow).toBe("1");
      expect(inline?.closest("td")?.textContent).toContain(contacts.data.contacts[1]!.email);
      await user.click(within(row).getByRole("button"));
      await user.click(await screen.findByRole("menuitem",{name:en.manufacturerProfileWorkspace.rowView}));
      const panel = await screen.findByRole("dialog");
      // PP:1078: «Просмотреть» — свойства строки (подпись и значение), замечание SME — у своего поля.
      expect(within(panel).getByText(contacts.data.contacts[1]!.email!)).toBeTruthy();
      expect(within(panel).getByRole("note").textContent).toContain("Replace the second email");
    } else expect(inline).toBeNull();
    expect(document.querySelector('[data-review-field="contacts.0.email"]')).toBeNull();
    expect(screen.getByText(/Contact 2.*Email/i)).toBeTruthy();
  });
  // MAN-44, REV-06…08: `reviewBanner` прототипа — «Замечания специалиста IMBC» с комментарием SME к отклонённой записи;
  // строка и карточка этой записи подсвечены жёлтым (`mfr-row-flagged`, `mfr-flagged`). Карточки «Файлы и история проверки» нет.
  it("a returned section shows the SME banner and the yellow highlight of the rejected document, without technical identifiers", async () => {
    setup(false, "documents", undefined, "returned", true);
    renderRoute("/profile/documents", { locale: "en" });
    const banner = await screen.findByText(en.manufacturerProfileWorkspace.smeComment, { selector: "[data-review-banner] strong" }, { timeout: 5000 });
    const box = banner.closest<HTMLElement>("[data-review-banner]")!;
    expect(box.className).toContain("mfr-notice-warning");
    const items = within(box).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(["Expired permit: Replace the expired certificate."]);
    // Принятое решение по разделу — не замечание.
    expect(screen.queryByText("Previously accepted section.")).toBeNull();
    const line = screen.getByText("Expired permit", { selector: ".mfr-file b" }).closest<HTMLElement>(".mfr-file")!;
    expect(line.classList.contains("mfr-row-flagged")).toBe(true);
    expect(line.closest(".mfr-flagged")).toBeTruthy();
    expect(within(line).getByText("Replace the expired certificate.")).toBeTruthy();
    expect(screen.queryByText(en.profileReviewHistory.title)).toBeNull();
    expect(screen.queryByText(en.profileView.editorTools)).toBeNull();
    expect(screen.queryByText(uuid(19))).toBeNull();
    expect(screen.queryByText(uuid(850))).toBeNull();
    expect(screen.queryByText(uuid(851))).toBeNull();
  });
  it("a verified profile shows no SME decisions in view or edit mode and never requests them", async () => {
    const api = setup(true);
    const { user } = renderRoute("/profile/documents", { locale: "en" });
    await screen.findByText("Historical permit");
    await user.click(screen.getByRole("button", { name: en.profileEditor.edit }));
    await screen.findByText("Current safety permit");
    expect(document.querySelector("[data-review-banner]")).toBeNull();
    expect(document.querySelector(".mfr-flagged, .mfr-row-flagged")).toBeNull();
    expect(screen.queryByText("Replace the expired certificate.")).toBeNull();
    expect(screen.queryByText(en.profileReviewHistory.title)).toBeNull();
    expect(api.mock.calls.some(([url]) => String(url).endsWith("/profiles/own/review"))).toBe(false);
  });
  it("shows historical requirements while viewing, current required types after explicit Edit and adds the new required document", async () => {
    const api = setup(false);
    const { user } = renderRoute("/profile/documents", { locale: "en" });
    await screen.findByText("Historical permit");
    expect(screen.queryByText("Current safety permit")).toBeNull();
    expect(api.mock.calls.some(([url]) => String(url).endsWith("/sections/documents/choices"))).toBe(false);
    await user.click(screen.getByRole("button", { name: en.profileEditor.edit }));
    const label = await screen.findByText("Current safety permit");
    expect(screen.queryByText("Historical permit")).toBeNull();
    // MAN-37: обязательный документ — своя карточка; «Загрузить файл» открывает окно только с полем файла, без выбора типа.
    await user.click(within(label.closest("section")!).getByRole("button", { name: en.profileView.upload }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("group", { name: en.profileDocuments.file })).toBeTruthy();
    expect(dialog.queryByRole("button", { name: en.profileDocuments.type })).toBeNull();
    expect(screen.queryByText(uuid(751))).toBeNull();
  });
  it.each(["documents", "certificates"] as const)(
    "identifies deleted historical %s by their frozen labels and original positions",
    async (kind) => {
      const decision = (id: number, comment: string) => ({
        id: uuid(id),
        outcome: "rejected" as const,
        comment,
        decidedAt: "2026-11-15T10:00:00Z",
      });
      const historicalType = { code: "historical-type", names: { en: "Old evidence type", ru: null, kk: null } };
      const subject = (id: number): ReviewItem["subject"] =>
        kind === "documents"
          ? { kind: "document", documentId: uuid(id) }
          : { kind: "certificate", certificateId: uuid(id) };
      const label = (positionInList: number, name: string): ReviewItem["label"] =>
        kind === "documents"
          ? { kind: "document", positionInList, type: historicalType, customName: name }
          : {
              kind: "certificate",
              positionInList,
              type: historicalType,
              customTypeName: name,
              number: "OLD-CERT-2016",
            };
      const items: ReviewItem[] = [
        {
          subject: subject(840),
          stableIdentityId: uuid(841),
          fileObjectId: null,
          label: label(2, "Undecided old evidence"),
          decision: null,
        },
        {
          subject: subject(850),
          stableIdentityId: uuid(851),
          fileObjectId: null,
          label: label(7, "Deleted old evidence"),
          decision: decision(860, "Correct the deleted old evidence."),
        },
        {
          subject: subject(870),
          stableIdentityId: uuid(871),
          fileObjectId: null,
          label: label(0, "First old evidence"),
          decision: decision(880, "Correct the first old evidence."),
        },
        {
          subject: subject(875),
          stableIdentityId: uuid(876),
          fileObjectId: null,
          // Запись без названия и типа узнаётся по исходной позиции в списке.
          label: kind === "documents"
            ? { kind: "document", positionInList: 2, type: null, customName: null }
            : { kind: "certificate", positionInList: 2, type: null, customTypeName: null, number: null },
          decision: decision(877, "Correct the unnamed old evidence."),
        },
        {
          subject: { kind: "file", fileVersionId: uuid(890) },
          stableIdentityId: null,
          fileObjectId: uuid(891),
          label: { kind: "file", originalName: "original-reviewed-scan.pdf" },
          decision: decision(892, "Replace this exact old scan."),
        },
      ];
      setup(false, kind, items, "returned");
      renderRoute(`/profile/${kind}`, { locale: "en" });
      // REV-06: удалённые записи показываются в баннере раздела по замороженной подписи — им больше негде стоять.
      const banner = (await screen.findByText(en.manufacturerProfileWorkspace.smeComment, { selector: "[data-review-banner] strong" }, { timeout: 5000 }))
        .closest<HTMLElement>("[data-review-banner]")!;
      const lines = within(banner).getAllByRole("listitem").map((item) => item.textContent);
      const number = kind === "certificates" ? ", Certificate number: OLD-CERT-2016" : "";
      expect(lines).toEqual([
        `Deleted old evidence${number}: Correct the deleted old evidence.`,
        `First old evidence${number}: Correct the first old evidence.`,
        `${en.profileReviewHistory.item[kind === "documents" ? "document" : "certificate"].replace("{number}", "3")}: Correct the unnamed old evidence.`,
        "original-reviewed-scan.pdf: Replace this exact old scan.",
      ]);
      expect(screen.queryByText("Undecided old evidence")).toBeNull();
      expect(screen.queryByText(uuid(850))).toBeNull();
      expect(screen.queryByText(uuid(890))).toBeNull();
    },
  );
});
