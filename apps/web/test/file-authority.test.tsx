import { ownPersonnelSchema } from "@imbc/contracts";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { ProfileFileHistory } from "@/features/profile/file-history";
import { describe, expect, it } from "vitest";
import { DiligencePage } from "@/routes/app/diligence";
import en from "../messages/en.json";
import { DD_API, DD_DATA, DD_URL, ddMe, ddId, stubDiligence } from "./support/diligence";
import { mainSection, MANUFACTURER, overview, ownProfile, uuid } from "./support/profile-fixtures";
import { problem, stubApi } from "./support/api";
import { renderRoute } from "./support/render";
const pdf = () => new File(["%PDF-test"], "late.pdf", { type: "application/pdf" });
const personnel = ownPersonnelSchema.parse({
  ...mainSection(),
  kind: "personnel",
  data: {
    editable: {
      managersCount: 2,
      engineersCount: null,
      productionWorkersCount: null,
      nonresidentCount: null,
      organisationChartIds: [],
      cvFileIds: [],
    },
    totalHeadcount: null,
    organisationCharts: [],
    cvs: [],
  },
});
describe("Astra: no-scan private scope controls", () => {
  it("DD confirmed upload403 must hide retained private content and block result Save", async () => {
    stubDiligence("expert", DD_DATA, {
      [`POST ${DD_API}/files/due_diligence_report`]: problem(403, "forbidden"),
      [`PUT ${DD_API}/override`]: problem(403, "forbidden"),
    });
    const { user } = renderRoute(DD_URL, {
      locale: "en",
      routes: [{ path: "/imbc/profiles/:profileId/due-diligence", Component: DiligencePage }],
    });
    await user.click(await screen.findByRole("button", { name: en.diligence.overrideTitle }));
    const dialog = screen.getByRole("dialog");
    await user.upload(within(dialog).getByLabelText(en.diligence.chooseReport), pdf());
    await within(dialog).findByRole("alert");
    expect(within(dialog).getByRole("button", { name: en.diligence.save }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByText(DD_DATA.checks[0]!.checkName)).toBeNull();
  });
  it("producer same actor moved from orgA to orgB must not accept old in-flight file into retained orgA draft", async () => {
    let me = MANUFACTURER;
    let resolve!: (r: Response) => void;
    const pending = new Promise<Response>((r) => {
      resolve = r;
    });
    stubApi({
      "GET /api/auth/me": () => Response.json(me),
      "GET /api/v1/profiles/own": { body: ownProfile() },
      "GET /api/v1/profiles/own/sections": { body: overview() },
      "GET /api/v1/profiles/own/sections/personnel": { body: personnel },
      "POST /api/v1/profiles/own/sections/personnel/files/organisation_chart": () => pending,
    });
    const { user, queryClient } = renderRoute("/profile/personnel", { locale: "en" });
    await user.upload(
      await screen.findByLabelText(
        en.profileAttachments.choose.replace("{label}", en.profilePersonnel.organisationCharts),
      ),
      pdf(),
    );
    me = { ...MANUFACTURER, user: { ...MANUFACTURER.user, organizationId: uuid(999) } };
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
    });
    expect(queryClient.getQueryData(["auth", "me"])).toEqual(me);
    await act(async () =>
      resolve(
        Response.json(
          {
            upload: {
              fileId: uuid(800),
              versionId: uuid(801),
              versionNumber: 1,
              originalName: "late.pdf",
              byteSize: 9,
              mediaType: "application/pdf",
              contentAvailable: true,
              uploadedAt: "2026-11-16T06:00:00.000Z",
              canDownload: false,
            },
          },
          { status: 201 },
        ),
      ),
    );
    await waitFor(() => expect(screen.queryByText("late.pdf")).toBeNull());
  });
});

describe("current file authority and retained drafts", () => {
  it("MAN-36 renders an own exact-version download after201 before section Save", async () => {
    const uploaded = {
      fileId: uuid(830),
      versionId: uuid(831),
      versionNumber: 1,
      originalName: "Own immediate.pdf",
      byteSize: 9,
      mediaType: "application/pdf",
      contentAvailable: true,
      uploadedAt: "2026-11-16T06:00:00.000Z",
      canDownload: true,
    };
    const requests = stubApi({
      "GET /api/auth/me": { body: MANUFACTURER },
      "GET /api/v1/profiles/own": { body: ownProfile() },
      "GET /api/v1/profiles/own/sections": { body: overview() },
      "GET /api/v1/profiles/own/sections/personnel": { body: personnel },
      "POST /api/v1/profiles/own/sections/personnel/files/organisation_chart": {
        status: 201,
        body: { upload: uploaded },
      },
    });
    const { user } = renderRoute("/profile/personnel", { locale: "en" });
    await user.upload(
      await screen.findByLabelText(
        en.profileAttachments.choose.replace("{label}", en.profilePersonnel.organisationCharts),
      ),
      pdf(),
    );
    await screen.findByText(uploaded.originalName);
    // Строка файла прототипа: «Просмотреть» открывает окно файла со ссылкой на точную версию.
    await user.click(screen.getByRole("button", { name: en.profileView.view }));
    const viewer = await screen.findByRole("dialog");
    expect(
      within(viewer).getByRole("link", { name: en.profileAttachments.download.replace("{version}", "1") }).getAttribute("href"),
    ).toBe(`/api/v1/files/${uploaded.fileId}/content?version=1`);
    expect(requests.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });
  it("a transient DD upload503 retains the SME comment and authorized saved report without latching access loss", async () => {
    stubDiligence("expert", DD_DATA, {
      [`POST ${DD_API}/files/due_diligence_report`]: problem(503, "storage_unavailable"),
    });
    const { user } = renderRoute(DD_URL, {
      locale: "en",
      routes: [{ path: "/imbc/profiles/:profileId/due-diligence", Component: DiligencePage }],
    });
    await user.click(await screen.findByRole("button", { name: en.diligence.overrideTitle }));
    const dialog = screen.getByRole("dialog"),
      comment = within(dialog).getByLabelText(en.diligence.comment);
    await user.clear(comment);
    await user.type(comment, "Preserve my unsaved explanation");
    await user.upload(within(dialog).getByLabelText(en.diligence.chooseReport), pdf());
    await within(dialog).findByRole("alert");
    expect((within(dialog).getByLabelText(en.diligence.comment) as HTMLTextAreaElement).value).toBe(
      "Preserve my unsaved explanation",
    );
    expect(within(dialog).getByRole("button", { name: en.diligence.save }).hasAttribute("disabled")).toBe(false);
    expect(screen.getByText(DD_DATA.checks[0]!.checkName)).toBeTruthy();
  });
  it("own history hides retained names and links after a confirmed403 while the same actor remains signed in", async () => {
    let denied = false;
    const old = {
      fileId: uuid(840),
      versionId: uuid(841),
      versionNumber: 1,
      originalName: "Private history only.pdf",
      byteSize: 9,
      mediaType: "application/pdf",
      contentAvailable: true,
      uploadedAt: "2026-11-16T06:00:00.000Z",
      canDownload: true,
    };
    stubApi({
      "GET /api/auth/me": { body: MANUFACTURER },
      "GET /api/v1/profiles/own": { body: ownProfile() },
      "GET /api/v1/profiles/own/sections": { body: overview() },
      "GET /api/v1/profiles/own/sections/personnel": { body: personnel },
      "GET /api/v1/profiles/own/sections/personnel/files/history": () =>
        denied
          ? Response.json({ status: 403, code: "forbidden" }, { status: 403 })
          : Response.json({
              items: [
                {
                  id: uuid(842),
                  revisionId: uuid(843),
                  editVersion: 1,
                  recordedAt: "2026-11-16T06:00:00.000Z",
                  file: old,
                },
              ],
              total: 1,
              offset: 0,
              limit: 50,
            }),
    });
    // MAN-44 (замечание владельца 06.12.2026): в разделе производителя истории версий файлов нет.
    renderRoute("/profile/personnel", { locale: "en" });
    await screen.findByLabelText(
      en.profileAttachments.choose.replace("{label}", en.profilePersonnel.organisationCharts),
    );
    expect(screen.queryByRole("button", { name: en.profileAttachments.history })).toBeNull();
    cleanup();
    // Сам компонент истории (сохранён для других ролей) по-прежнему прячет удержанные имена после 403.
    const { user, queryClient } = renderRoute("/", { locale: "en", routes: [{ path: "/", element: <ProfileFileHistory kind="personnel" /> }] });
    await user.click(await screen.findByRole("button", { name: en.profileAttachments.history }));
    await screen.findByText(old.originalName);
    denied = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["profile", "file-history"] });
    });
    await waitFor(() => expect(screen.queryByText(old.originalName)).toBeNull());
    expect(screen.queryByRole("link", { name: en.profileAttachments.download.replace("{version}", "1") })).toBeNull();
  });
  it("same-UID staff organization change discards the old DD editor and its delayed uploaded result", async () => {
    let me = ddMe("expert"),
      resolve!: (response: Response) => void;
    const pending = new Promise<Response>((r) => {
      resolve = r;
    });
    stubDiligence("expert", DD_DATA, {
      "GET /api/auth/me": () => Response.json(me),
      [`GET ${DD_API}`]: () =>
        me.user.organizationId === ddId(2)
          ? Response.json(DD_DATA)
          : Response.json({ status: 403, code: "forbidden" }, { status: 403 }),
      [`POST ${DD_API}/files/due_diligence_report`]: () => pending,
    });
    const { user, queryClient } = renderRoute(DD_URL, {
      locale: "en",
      routes: [{ path: "/imbc/profiles/:profileId/due-diligence", Component: DiligencePage }],
    });
    await user.click(await screen.findByRole("button", { name: en.diligence.overrideTitle }));
    await user.upload(within(screen.getByRole("dialog")).getByLabelText(en.diligence.chooseReport), pdf());
    me = { ...me, user: { ...me.user, organizationId: ddId(999) } };
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
    });
    await act(async () =>
      resolve(
        Response.json(
          {
            upload: {
              fileId: uuid(850),
              versionId: uuid(851),
              versionNumber: 1,
              originalName: "Private old staff scope.pdf",
              byteSize: 9,
              mediaType: "application/pdf",
              contentAvailable: true,
              uploadedAt: "2026-11-16T06:00:00.000Z",
              canDownload: false,
            },
          },
          { status: 201 },
        ),
      ),
    );
    await waitFor(() => expect(screen.queryByText("Private old staff scope.pdf")).toBeNull());
    expect(screen.queryByText(DD_DATA.checks[0]!.checkName)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
