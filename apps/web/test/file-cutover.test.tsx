import { act, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { hasFileContent, canDownloadFile } from "@/features/profile/file-capabilities";
import { mergeFileObservations } from "@/features/profile/file-observations";
import { SurveyReportUpload } from "@/features/site-survey/report-upload";
import { DiligenceReportUpload } from "@/features/diligence/report-upload";
import { SurveyFailure } from "@/features/site-survey/feedback";
import { DiligenceFailure } from "@/features/diligence/feedback";
import { ReviewFailure } from "@/features/reviews/feedback";
import { EditorResult } from "@/features/profile/editor-feedback";
import { ApiError } from "@/lib/api";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";
import { file, PROFILE, PATH } from "./support/survey";
import { DD_PROFILE, DD_API } from "./support/diligence";

describe("current file availability without scanner workflow", () => {
  it("keeps available unbound candidates distinct from download permission and unavailable captured pins", () => {
    const original = file(7),
      unbound = { ...original, canDownload: false };
    expect(hasFileContent(unbound)).toBe(true);
    expect(canDownloadFile(unbound)).toBe(false);
    expect(canDownloadFile(original)).toBe(true);
    expect(hasFileContent({ ...original, contentAvailable: false, canDownload: false })).toBe(false);
    expect(hasFileContent({ ...original, versionId: null })).toBe(false);
    expect(canDownloadFile({ ...original, versionNumber: null })).toBe(false);
    for (const changed of [
      { versionId: undefined },
      { versionNumber: undefined },
      { versionNumber: 0 },
      { versionNumber: "7" },
      { fileId: "unscoped" },
      { contentAvailable: "true" },
    ])
      expect(canDownloadFile({ ...original, ...changed } as never)).toBe(false);
  });
  it("refreshes only availability/permission for all three matching pins, leaving facts and edit intent intact", () => {
    const original = file(7),
      retained = { editVersion: 4, draftName: "Unsaved name", report: original };
    const observed = {
      editVersion: 99,
      draftName: "Other editor",
      report: { ...original, originalName: "Do not overwrite", contentAvailable: false, canDownload: false },
    };
    const before = JSON.stringify(retained);
    expect(mergeFileObservations(retained, observed)).toEqual({
      ...retained,
      report: { ...original, contentAvailable: false, canDownload: false },
    });
    expect(JSON.stringify(retained)).toBe(before);
    for (const changed of [{ fileId: PROFILE }, { versionId: PROFILE }, { versionNumber: 8 }])
      expect(mergeFileObservations(retained, { ...observed, report: { ...observed.report, ...changed } })).toEqual(
        retained,
      );
  });
  it.each(["survey", "diligence"] as const)(
    "%s ignores a completed upload after its editor became disabled",
    async (kind) => {
      let release!: (response: Response) => void;
      const upload = { ...file(1), canDownload: false },
        changed = vi.fn(),
        blocked = vi.fn(),
        lost = vi.fn();
      const path = kind === "survey" ? `${PATH}/files` : `${DD_API}/files/due_diligence_report`;
      const calls = stubApi({
        [`POST ${path}`]: () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      });
      function Editor() {
        const [disabled, setDisabled] = useState(false);
        return (
          <>
            <button onClick={() => setDisabled(true)}>Lock editor</button>
            {kind === "survey" ? (
              <SurveyReportUpload
                profileId={PROFILE}
                actorId={PROFILE}
                value={null}
                retained={null}
                required
                allowRemove
                disabled={disabled}
                onChange={changed}
                onBlocked={blocked}
                onWorking={blocked}
                authorityLost={lost}
              />
            ) : (
              <DiligenceReportUpload
                profileId={DD_PROFILE}
                actorId={PROFILE}
                purpose="due_diligence_report"
                existingId={null}
                retained={null}
                disabled={disabled}
                onChange={changed}
                onBlocked={blocked}
                authorityLost={lost}
              />
            )}
          </>
        );
      }
      const { user } = renderRoute("/file-test", { locale: "en", routes: [{ path: "/file-test", Component: Editor }] });
      const label = kind === "survey" ? en.siteSurvey.chooseReport : en.diligence.chooseReport;
      await user.upload(screen.getByLabelText(label), new File(["%PDF"], "candidate.pdf", { type: "application/pdf" }));
      await user.click(screen.getByRole("button", { name: "Lock editor" }));
      await act(async () => release(Response.json({ upload }, { status: 201 })));
      await waitFor(() => expect(screen.queryByText(upload.originalName!)).toBeNull());
      expect(changed).not.toHaveBeenCalled();
      expect(calls.mock.calls).toHaveLength(1);
      expect(screen.queryByRole("link")).toBeNull();
    },
  );
  it.each(["en", "ru", "kk"] as const)(
    "%s separates missing, corrupt and transient storage problems without raw details",
    async (locale) => {
      const messages = { en, ru, kk }[locale];
      const components = [SurveyFailure, DiligenceFailure, ReviewFailure];
      function Problems() {
        return (
          <>
            <section aria-label="Section save">
              <EditorResult failure="file_content_unavailable" saved={false} reload={() => {}} />
              <EditorResult failure="file_content_corrupt" saved={false} reload={() => {}} />
              <EditorResult failure="storage_unavailable" saved={false} reload={() => {}} />
            </section>
            {components.map((Failure, index) => (
              <section key={index} aria-label={`Surface ${index}`}>
                <Failure error={new ApiError(409, "file_content_unavailable", "Private raw detail")} />
                <Failure error={new ApiError(409, "file_content_corrupt", "Private raw detail")} />
                <Failure error={new ApiError(503, "storage_unavailable", "Private raw detail")} />
              </section>
            ))}
          </>
        );
      }
      renderRoute("/file-test", { locale, routes: [{ path: "/file-test", Component: Problems }] });
      for (const [index, errors] of [
        messages.siteSurvey.errors,
        messages.diligence.errors,
        messages.reviewWorkflow.errors,
      ].entries()) {
        const section = within(screen.getByRole("region", { name: `Surface ${index}` }));
        expect(section.getByText(errors.fileUnavailable)).toBeTruthy();
        expect(section.getByText(errors.fileCorrupt)).toBeTruthy();
        expect(section.getByText(errors.storage)).toBeTruthy();
      }
      const save = within(screen.getByRole("region", { name: "Section save" }));
      for (const key of ["file_content_unavailable", "file_content_corrupt", "storage_unavailable"] as const)
        expect(save.getByText(messages.profileEditor.errors[key])).toBeTruthy();
      expect(document.body.textContent).not.toContain("Private raw detail");
      expect(document.body.textContent).not.toContain("file_content_");
    },
  );
});
