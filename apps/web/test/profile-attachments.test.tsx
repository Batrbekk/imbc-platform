// Real section routes and BFF requests: candidate uploads, completed registrations and captured versions.
import {
  ownDocumentsSchema,
  ownPersonnelSchema,
  ownProductionSchema,
  profileFileSchema,
  type DocumentsRead,
  type DocumentsWrite,
  type PersonnelRead,
  type PersonnelWrite,
  type ProfileFile,
  type ProductionRead,
  type ProductionWrite,
  type SectionRead,
} from "@imbc/contracts";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { ProfileFileHistory } from "@/features/profile/file-history";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { problem, stubApi, type ApiReply } from "./support/api";
import { mainSection, MANUFACTURER, overview, ownProfile, uuid } from "./support/profile-fixtures";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const OLD_FILE = uuid(200);
const NEW_FILE = uuid(201);
const SECOND_FILE = uuid(202);
const DOCUMENT_TYPE = {
  id: uuid(400),
  code: "additional_document",
  customNameAllowed: true,
  names: { en: "Additional document", ru: "Дополнительный документ", kk: "Қосымша құжат" },
};
const documentChoices = {
  items: [
    {
      id: DOCUMENT_TYPE.id,
      code: DOCUMENT_TYPE.code,
      name: DOCUMENT_TYPE.names.en,
      parentCode: null,
      customNameAllowed: true,
    },
  ],
  total: 1,
  page: 1,
  pageSize: 100,
};
const personnelEmpty: PersonnelWrite = {
  managersCount: null,
  engineersCount: null,
  productionWorkersCount: null,
  nonresidentCount: null,
  organisationChartIds: [],
  cvFileIds: [],
};
// P1-№6: the personnel editor no longer shows «Of whom non-residents» and leaves the stored residency count out of the save body.
const withoutResidency = (data: PersonnelWrite): PersonnelWrite => {
  const written = { ...data };
  delete written.nonresidentCount;
  return written;
};
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const pdf = (name: string) => new File(["%PDF-1.7\nfixture\n%%EOF"], name, { type: "application/pdf" });
const chooseLabel = (label: string, template = en.profileAttachments.choose) => template.replace("{label}", label);
const downloadLabel = (version: number, template = en.profileAttachments.download) =>
  template.replace("{version}", String(version));

function file(fileId: string, overrides: Partial<ProfileFile> = {}): ProfileFile {
  return profileFileSchema.parse({
    fileId,
    versionId: uuid(fileId === OLD_FILE ? 500 : 501),
    versionNumber: 1,
    originalName: "Organisation chart.pdf",
    byteSize: 2048,
    mediaType: "application/pdf",
    contentAvailable: true,
    uploadedAt: "2026-11-16T06:00:00.000Z",
    canDownload: true,
    ...overrides,
  });
}
const completedFile = (fileId = NEW_FILE, name = "New chart.pdf") =>
  file(fileId, {
    originalName: name,
    contentAvailable: true,
    canDownload: false,
  });
function personnelSection(
  data: Partial<PersonnelRead> = {},
  overrides: Partial<SectionRead<PersonnelRead>> = {},
): SectionRead<PersonnelRead> {
  return ownPersonnelSchema.parse({
    ...mainSection(),
    kind: "personnel",
    data: { editable: personnelEmpty, totalHeadcount: null, organisationCharts: [], cvs: [], ...data },
    ...overrides,
  });
}
function documentRow(
  identityId: string,
  customName: string,
  fileId: string | null = null,
): DocumentsWrite["documents"][number] {
  return { identityId, documentTypeId: DOCUMENT_TYPE.id, customName, fileId };
}
function documentsSection(rows: DocumentsWrite["documents"], files: ProfileFile[] = []): SectionRead<DocumentsRead> {
  return ownDocumentsSchema.parse({
    ...mainSection(),
    kind: "documents",
    data: {
      editable: { documents: rows },
      requiredTypes: [],
      requirementSource: "current",
      documents: rows.map((row) => ({
        identityId: row.identityId,
        documentType: DOCUMENT_TYPE,
        status: "uploaded",
        file: files.find((file) => file.fileId === row.fileId) ?? null,
      })),
    },
  });
}
function productionSection(data: Partial<ProductionRead> = {}): SectionRead<ProductionRead> {
  return ownProductionSchema.parse({
    ...mainSection(),
    kind: "production",
    completeness: { percent: 100, missing: [] },
    data: {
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
      ...data,
    },
  });
}

/** A stateful BFF: PUT saves the draft; later GET returns the same stored section. */
function sectionApi<
  Read extends PersonnelRead | DocumentsRead | ProductionRead,
  Write extends PersonnelWrite | DocumentsWrite | ProductionWrite,
>(
  kind: "personnel" | "documents" | "production",
  initial: SectionRead<Read>,
  extras: Record<string, ApiReply> = {},
  saveData?: (write: Write, current: Read) => Read,
) {
  const path = `/api/v1/profiles/own/sections/${kind}`;
  let current = initial;
  const writes: { editVersion: number; data: Write }[] = [];
  const requests = stubApi({
    "GET /api/auth/me": { body: MANUFACTURER },
    "GET /api/v1/profiles/own": { body: ownProfile({ status: initial.profileStatus }) },
    "GET /api/v1/profiles/own/sections": { body: overview() },
    "GET /api/v1/dictionaries/document_type/choices": { body: documentChoices },
    [`GET ${path}`]: () => Response.json(current),
    [`PUT ${path}`]: (_url, init) => {
      const write = JSON.parse(String(init?.body)) as { editVersion: number; data: Write };
      writes.push(write);
      current = {
        ...current,
        editVersion: current.editVersion + 1,
        savedAt: "2026-11-16T06:10:00Z",
        data: saveData ? saveData(write.data, current.data) : ({ ...current.data, editable: write.data } as Read),
      };
      return Response.json(current);
    },
    ...extras,
  });
  return {
    requests,
    writes,
    path,
    setState: (next: SectionRead<Read>) => {
      current = next;
    },
  };
}
const chartRegion = () => screen.getByRole("region", { name: en.profilePersonnel.organisationCharts });
const equipmentCard = (index: number) => {
  const card = document.getElementById(`profile-equipment-${index}`);
  if (!card) throw new Error(`Equipment ${index} not rendered`);
  return card;
};
/** Строка файла прототипа: «Просмотреть» открывает окно файла, ссылка на точную версию — в нём (PP:469 `fileActions`). */
const viewerLink = async (user: ReturnType<typeof renderRoute>["user"], region: HTMLElement, version: number) => {
  await user.click(within(region).getByRole("button", { name: en.profileView.view }));
  const viewer = await screen.findByRole("dialog");
  const href = within(viewer).getByRole("link", { name: downloadLabel(version) }).getAttribute("href");
  await user.click(within(viewer).getByRole("button", { name: en.portal.ui.close }));
  return href;
};
const waitForNoDialog = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
/** Строка документа (`.mfr-file`) по её названию — до открытия окна записи. */
const documentLine = async (title: string) => (await screen.findByText(title, { selector: ".mfr-file b" })).closest<HTMLElement>(".mfr-file")!;
/** «Заменить» строки документа открывает окно записи (`showRowForm`) с полем файла. */
const openDocument = async (user: ReturnType<typeof renderRoute>["user"], title: string) => {
  await user.click(within(await documentLine(title)).getByRole("button", { name: en.profileView.replace }));
  return within(await screen.findByRole("dialog"));
};
const applyDocument = async (user: ReturnType<typeof renderRoute>["user"]) =>
  user.click(within(screen.getByRole("dialog")).getByRole("button", { name: en.manufacturerProfileWorkspace.rowApply }));
const requestCount = (requests: ReturnType<typeof stubApi>, method: string, path: string) =>
  requests.mock.calls.filter(([url, init]) => (init?.method ?? "GET") === method && String(url).startsWith(path))
    .length;

describe("manufacturer attachments in real section forms (MAN-19, MAN-36, DATA-05/06)", () => {
  it.each([true, false] as const)(
    "a dirty draft observes exact file availability=%s after explicit metadata refresh without replacing input or its editVersion",
    async (contentAvailable) => {
      const savedFile = file(OLD_FILE, {
        originalName: "Saved chart.pdf",
        contentAvailable: false,
        canDownload: false,
      });
      const initial = personnelSection({
        editable: { ...personnelEmpty, managersCount: 1, organisationChartIds: [OLD_FILE] },
        organisationCharts: [savedFile],
      });
      const attempts: { editVersion: number; data: PersonnelWrite }[] = [];
      const api = sectionApi<PersonnelRead, PersonnelWrite>("personnel", initial, {
        "PUT /api/v1/profiles/own/sections/personnel": (_url, init) => {
          attempts.push(JSON.parse(String(init?.body)) as { editVersion: number; data: PersonnelWrite });
          return Response.json(
            { status: 409, code: "section_changed" },
            {
              status: 409,
              headers: { "content-type": "application/problem+json" },
            },
          );
        },
      });
      const { user, queryClient } = renderRoute("/profile/personnel", { locale: "en" });
      const managers = await screen.findByRole("spinbutton", { name: en.profilePersonnel.managersCount }, { timeout: 3000 });
      await user.clear(managers);
      await user.type(managers, "7");
      expect(within(chartRegion()).getByText(en.profileAttachments.state.unavailable)).toBeTruthy();
      const terminal = file(OLD_FILE, {
        originalName: savedFile.originalName,
        versionId: savedFile.versionId,
        contentAvailable,
        canDownload: contentAvailable,
      });
      // Another editor changed content meanwhile; only matching file-version observations may refresh this draft.
      api.setState(
        personnelSection(
          { editable: { ...initial.data.editable, managersCount: 99 }, organisationCharts: [terminal] },
          { editVersion: 4 },
        ),
      );
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ["profile", "sections", "personnel"] });
      });
      // Доступный файл — без плашки «недоступен», с «Просмотреть»; недоступный — плашка и без просмотра и ссылок.
      if (contentAvailable)
        await within(chartRegion()).findByRole("button", { name: en.profileView.view }, { timeout: 3000 });
      else expect(await within(chartRegion()).findByText(en.profileAttachments.state.unavailable, {}, { timeout: 3000 })).toBeTruthy();
      expect(within(chartRegion()).queryByText(en.profileAttachments.state.unavailable) === null).toBe(contentAvailable);
      expect((managers as HTMLInputElement).value).toBe("7");
      if (contentAvailable)
        expect(await viewerLink(user, chartRegion(), 1)).toBe(`/api/v1/files/${OLD_FILE}/content?version=1`);
      else {
        expect(within(chartRegion()).queryAllByRole("link")).toHaveLength(0);
        expect(within(chartRegion()).queryByRole("button", { name: en.profileView.view })).toBeNull();
      }
      expect(
        requestCount(api.requests, "GET", "/api/v1/profiles/own/sections/personnel/files/organisation_chart/"),
      ).toBe(0);
      await user.click(screen.getByRole("button", { name: en.profileEditor.save }));
      await screen.findByText(en.profileEditor.errors.section_changed, {}, { timeout: 3000 });
      expect(attempts).toEqual([
        { editVersion: 3, data: withoutResidency({ ...personnelEmpty, managersCount: 7, organisationChartIds: [OLD_FILE] }) },
      ]);
      expect((managers as HTMLInputElement).value).toBe("7");
    },
    10_000,
  );

  it.each(["chart-first", "cv-first"] as const)(
    "sibling uploads resolved in the same React batch preserve both IDs and prior counts (%s)",
    async (order) => {
      const chartUpload = deferred<Response>();
      const cvUpload = deferred<Response>();
      const chartTarget = "/api/v1/profiles/own/sections/personnel/files/organisation_chart";
      const cvTarget = "/api/v1/profiles/own/sections/personnel/files/cv";
      const original = {
        ...personnelEmpty,
        managersCount: 5,
        engineersCount: 2,
        productionWorkersCount: 3,
        nonresidentCount: 1,
      };
      const api = sectionApi<PersonnelRead, PersonnelWrite>(
        "personnel",
        personnelSection({ editable: original, totalHeadcount: 10 }),
        {
          [`POST ${chartTarget}`]: () => chartUpload.promise,
          [`POST ${cvTarget}`]: () => cvUpload.promise,
          [`GET ${chartTarget}/${NEW_FILE}`]: {
            body: { upload: file(NEW_FILE, { originalName: "Sibling chart.pdf" }) },
          },
          [`GET ${cvTarget}/${SECOND_FILE}`]: {
            body: { upload: file(SECOND_FILE, { originalName: "Sibling CV.pdf" }) },
          },
        },
      );
      const { user } = renderRoute("/profile/personnel", { locale: "en" });
      const managers = await screen.findByRole("spinbutton", { name: en.profilePersonnel.managersCount });
      await user.clear(managers);
      await user.type(managers, "7");
      await user.upload(
        screen.getByLabelText(chooseLabel(en.profilePersonnel.organisationCharts)),
        pdf("Sibling chart.pdf"),
      );
      await user.upload(screen.getByLabelText(chooseLabel(en.profilePersonnel.cvs)), pdf("Sibling CV.pdf"));
      expect(requestCount(api.requests, "POST", chartTarget)).toBe(1);
      expect(requestCount(api.requests, "POST", cvTarget)).toBe(1);
      await act(async () => {
        const chartResult = Response.json({ upload: completedFile(NEW_FILE, "Sibling chart.pdf") }, { status: 201 });
        const cvResult = Response.json({ upload: completedFile(SECOND_FILE, "Sibling CV.pdf") }, { status: 201 });
        if (order === "chart-first") {
          chartUpload.resolve(chartResult);
          cvUpload.resolve(cvResult);
        } else {
          cvUpload.resolve(cvResult);
          chartUpload.resolve(chartResult);
        }
      });
      await user.click(screen.getByRole("button", { name: en.profileEditor.save }));
      await screen.findByText(en.profileEditor.saved);
      expect(api.writes).toEqual([
        {
          editVersion: 3,
          data: withoutResidency({ ...original, managersCount: 7, organisationChartIds: [NEW_FILE], cvFileIds: [SECOND_FILE] }),
        },
      ]);
    },
  );

  it("an equivalent explicit Production refresh keeps an in-flight equipment upload mounted and a batched name edit keeps its late photo", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const upload = deferred<Response>();
    const existing = { name: "Existing press", typeId: null, quantity: 1, photoId: OLD_FILE, productIdentityIds: [] };
    const waiting = { name: "Lathe", typeId: null, quantity: 2, photoId: null, productIdentityIds: [] };
    const editable: ProductionWrite = {
      areaSqm: "1000",
      workshopCount: 1,
      utilisationPercent: "50",
      processEntryIds: [],
      photoIds: [],
      equipment: [existing, waiting],
    };
    const initial = productionSection({
      editable,
      equipmentPhotos: [completedFile(OLD_FILE, "Existing press.pdf"), null],
    });
    const target = "/api/v1/profiles/own/sections/production/files/production_photo";
    const choices = { items: [], total: 0, page: 1, pageSize: 100 };
    const api = sectionApi<ProductionRead, ProductionWrite>("production", initial, {
      "GET /api/v1/profiles/own/sections/production/choices": { body: [] },
      "GET /api/v1/dictionaries/process/choices": { body: choices },
      "GET /api/v1/dictionaries/equipment_type/choices": { body: choices },
      [`POST ${target}`]: () => upload.promise,
      [`GET ${target}/${NEW_FILE}`]: {
        body: { upload: file(NEW_FILE, { originalName: "Lathe.png", mediaType: "image/png" }) },
      },
    });
    const { user, queryClient } = renderRoute("/profile/production", { locale: "en" });
    const table=await screen.findByRole("table",{name:en.profileProduction.equipment});await user.click(within(table).getAllByRole("button")[1]!);
    await user.click(await screen.findByRole("menuitem",{name:en.manufacturerProfileWorkspace.rowEdit}));
    await user.upload(
      within(equipmentCard(1)).getByLabelText(chooseLabel(en.profileProduction.equipmentPhoto)),
      new File(["image fixture"], "Lathe.png", { type: "image/png" }),
    );
    const uploadButton = within(equipmentCard(1)).getByRole("button", { name: en.profileAttachments.uploading });
    expect(uploadButton).toBeTruthy();
    // Fresh JSON objects with equivalent editable values must not replace the WeakMap-keyed local rows.
    api.setState(
      productionSection({
        editable: structuredClone(editable),
        equipmentPhotos: [file(OLD_FILE, { originalName: "Existing press.pdf" }), null],
      }),
    );
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["profile", "sections", "production"] });
    });
    expect((within(screen.getByRole("dialog")).getByRole("button",{name:en.manufacturerProfileWorkspace.rowApply}) as HTMLButtonElement).disabled).toBe(true);
    expect(within(equipmentCard(1)).getByRole("button", { name: en.profileAttachments.uploading })).toBe(uploadButton);
    const name = within(equipmentCard(1)).getByRole("textbox", { name: en.profileProduction.name });
    await act(async () => {
      fireEvent.change(name, { target: { value: "Lathe with revised name" } });
      upload.resolve(
        Response.json({ upload: { ...completedFile(NEW_FILE, "Lathe.png"), mediaType: "image/png" } }, { status: 201 }),
      );
    });
    expect(await within(equipmentCard(1)).findByText("Lathe.png")).toBeTruthy();
    expect(
      (within(equipmentCard(1)).getByRole("textbox", { name: en.profileProduction.name }) as HTMLInputElement).value,
    ).toBe("Lathe with revised name");
    await user.click(within(screen.getByRole("dialog")).getByRole("button",{name:en.manufacturerProfileWorkspace.rowApply}));
    await user.click(within(table).getAllByRole("button")[1]!);await user.click(await screen.findByRole("menuitem",{name:en.manufacturerProfileWorkspace.rowView}));
    expect(within(screen.getByRole("dialog")).getByText("Lathe.png")).toBeTruthy();await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: en.profileEditor.save }));
    await screen.findByText(en.profileEditor.saved);
    expect(api.writes).toEqual([
      {
        editVersion: 3,
        data: {
          ...editable,
          equipment: [existing, { ...waiting, name: "Lathe with revised name", photoId: NEW_FILE }],
        },
      },
    ]);
  });

  it("completed201 candidate preserves a concurrent edit, blocks Save only during HTTPupload and binds only on Save", async () => {
    const upload = deferred<Response>(),
      uploaded = completedFile();
    const post = "/api/v1/profiles/own/sections/personnel/files/organisation_chart";
    const api = sectionApi<PersonnelRead, PersonnelWrite>(
      "personnel",
      personnelSection(),
      {
        [`POST ${post}`]: () => upload.promise,
      },
      (editable) => ({ editable, totalHeadcount: null, organisationCharts: [file(NEW_FILE)], cvs: [] }),
    );
    const { user } = renderRoute("/profile/personnel", { locale: "en" });
    await user.upload(
      await screen.findByLabelText(chooseLabel(en.profilePersonnel.organisationCharts)),
      pdf("New chart.pdf"),
    );
    await user.type(screen.getByRole("spinbutton", { name: en.profilePersonnel.managersCount }), "7");
    expect(screen.getByRole("button", { name: en.profileEditor.save }).hasAttribute("disabled")).toBe(true);
    await user.keyboard("{Enter}");
    expect(api.writes).toEqual([]);
    await act(async () => upload.resolve(Response.json({ upload: uploaded }, { status: 201 })));
    // Загруженный, но ещё не привязанный файл: «не сохранён», содержимое есть (без плашки «недоступен»), скачать нельзя.
    expect(await within(chartRegion()).findByText(en.profileAttachments.unsaved)).toBeTruthy();
    expect(within(chartRegion()).queryByText(en.profileAttachments.state.unavailable)).toBeNull();
    expect(within(chartRegion()).queryAllByRole("link")).toHaveLength(0);
    expect(within(chartRegion()).queryByRole("button", { name: en.profileView.view })).toBeNull();
    expect(api.writes).toEqual([]);
    const postCall = api.requests.mock.calls.find(([url, init]) => String(url) === post && init?.method === "POST")!;
    expect(postCall[1]!.body).toBeInstanceOf(FormData);
    await user.click(screen.getByRole("button", { name: en.profileEditor.save }));
    await screen.findByText(en.profileEditor.saved);
    expect(api.writes).toEqual([
      { editVersion: 3, data: withoutResidency({ ...personnelEmpty, managersCount: 7, organisationChartIds: [NEW_FILE] }) },
    ]);
    expect(await viewerLink(user, chartRegion(), 1)).toBe(`/api/v1/files/${NEW_FILE}/content?version=1`);
    expect(requestCount(api.requests, "GET", `${post}/${NEW_FILE}`)).toBe(0);
    expect(api.requests.mock.calls.some(([url]) => String(url).includes("/versions"))).toBe(false);
  });

  it("MAN-40: an uploaded file is marked unsaved until Save and leaving the section warns about it", async () => {
    const post = "/api/v1/profiles/own/sections/personnel/files/organisation_chart";
    sectionApi<PersonnelRead, PersonnelWrite>(
      "personnel",
      personnelSection(),
      { [`POST ${post}`]: { status: 201, body: { upload: completedFile() } } },
      (editable) => ({ editable, totalHeadcount: null, organisationCharts: [file(NEW_FILE)], cvs: [] }),
    );
    const { user } = renderRoute("/profile/personnel", { locale: "en" });
    await user.upload(
      await screen.findByLabelText(chooseLabel(en.profilePersonnel.organisationCharts)),
      pdf("New chart.pdf"),
    );
    const a = en.profileAttachments,
      e = en.profileEditor;
    expect(await within(chartRegion()).findByText(a.unsaved)).toBeTruthy();
    expect(within(chartRegion()).getByText(a.unsavedHint.replace("{save}", e.save))).toBeTruthy();
    await user.click(screen.getByRole("link", { name: /^Contacts,/ }));
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.getByText(e.unsavedFiles.replace("{save}", e.save), { exact: false })).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: e.stay }));
    await user.click(screen.getByRole("button", { name: e.save }));
    await screen.findByText(e.saved);
    expect(within(chartRegion()).queryByText(a.unsaved)).toBeNull();
  });

  it("known unavailable captured bytes show localized metadata and no download", async () => {
    sectionApi<PersonnelRead, PersonnelWrite>(
      "personnel",
      personnelSection({
        editable: { ...personnelEmpty, organisationChartIds: [OLD_FILE] },
        organisationCharts: [file(OLD_FILE, { contentAvailable: false, canDownload: false })],
      }),
    );
    renderRoute("/profile/personnel", { locale: "kk" });
    expect(await screen.findByText(kk.profileAttachments.state.unavailable)).toBeTruthy();
    expect(screen.getByRole("region", { name: kk.profilePersonnel.organisationCharts }).querySelector("a")).toBeNull();
  });

  it.each([
    ["en", en],
    ["ru", ru],
    ["kk", kk],
  ] as const)(
    "a frozen section in %s downloads captured version 3 and makes no latest-upload request",
    async (locale, messages) => {
      const captured = file(OLD_FILE, { versionId: uuid(503), versionNumber: 3, originalName: "Captured chart.pdf" });
      const api = sectionApi<PersonnelRead, PersonnelWrite>(
        "personnel",
        personnelSection(
          {
            editable: { ...personnelEmpty, organisationChartIds: [OLD_FILE] },
            organisationCharts: [captured],
          },
          { profileStatus: "verified", revisionState: "verified", readOnly: false },
        ),
      );
      const { user } = renderRoute("/profile/personnel", { locale });
      // MFR-02 read view (PP:495): the chart is a file row with «View»; the viewer offers the captured version.
      const region = await screen.findByRole("region", { name: messages.profileView.orgChart });
      expect(within(region).queryByRole("button", { name: messages.profileAttachments.upload })).toBeNull();
      expect(
        within(region).queryByLabelText(chooseLabel(messages.profilePersonnel.organisationCharts, messages.profileAttachments.choose)),
      ).toBeNull();
      await user.click(within(region).getByRole("button", { name: messages.profileView.view }));
      const viewer = await screen.findByRole("dialog");
      expect(
        within(viewer)
          .getByRole("link", { name: downloadLabel(3, messages.profileAttachments.download) })
          .getAttribute("href"),
      ).toBe(`/api/v1/files/${OLD_FILE}/content?version=3`);
      expect(
        requestCount(api.requests, "GET", "/api/v1/profiles/own/sections/personnel/files/organisation_chart/"),
      ).toBe(0);
      expect(api.writes).toEqual([]);
    },
  );

  it("DES-13: add to draft is local; cancel does not save, and an explicit section save survives reloading", async () => {
    const target = "/api/v1/profiles/own/sections/documents/files/document_file", uploaded = completedFile(NEW_FILE, "Manual.pdf");
    const api = sectionApi<DocumentsRead, DocumentsWrite>("documents", documentsSection([]), {
      [`POST ${target}`]: {status:201,body:{upload:uploaded}},
    }, editable => documentsSection(editable.documents,[file(NEW_FILE,{originalName:"Manual.pdf"})]).data!);
    const {user}=renderRoute("/profile/documents",{locale:"en"});
    const add=async()=>{await user.click(await screen.findByRole("button",{name:en.profileDocuments.add}));return within(await screen.findByRole("dialog"));};
    const abandoned=await add(); await user.click(abandoned.getByRole("button",{name:en.portal.ui.cancel})); expect(api.writes).toEqual([]);
    const dlg=await add();
    await user.click(dlg.getByRole("button",{name:en.profileDocuments.type}));
    await user.click(await screen.findByRole("option",{name:DOCUMENT_TYPE.names.en!}));
    await user.type(dlg.getByRole("textbox",{name:en.profileDocuments.name}),"Equipment manual");
    await user.upload(dlg.getByLabelText(chooseLabel(en.profileDocuments.file)),pdf("Manual.pdf"));
    await dlg.findByText("Manual.pdf");
    await user.click(dlg.getByRole("button",{name:en.manufacturerProfileWorkspace.documentToDraft}));
    expect(api.writes).toEqual([]);
    await user.click(screen.getByRole("button",{name:en.manufacturerProfileWorkspace.saveDraft}));
    await screen.findByText(en.profileEditor.saved);
    expect(api.writes).toHaveLength(1);
    cleanup();renderRoute("/profile/documents",{locale:"en"});
    expect(await documentLine("Equipment manual")).toBeTruthy();
    expect(api.writes).toHaveLength(1);
  });

  it("replacing a document creates a new file object at version 1 and only Save replaces its binding", async () => {
    const row = documentRow(uuid(300), "Working instructions", OLD_FILE);
    const target = "/api/v1/profiles/own/sections/documents/files/document_file";
    const uploaded = completedFile(NEW_FILE, "Replacement.pdf");
    const api = sectionApi<DocumentsRead, DocumentsWrite>(
      "documents",
      documentsSection([row], [file(OLD_FILE, { versionNumber: 4 })]),
      {
        [`POST ${target}`]: { status: 201, body: { upload: uploaded } },
      },
      (editable, current) => ({
        ...current,
        editable,
        documents: current.documents.map((item) => ({
          ...item,
          file: file(NEW_FILE, { originalName: uploaded.originalName }),
        })),
      }),
    );
    const { user } = renderRoute("/profile/documents", { locale: "en" });
    // MAN-37: строка документа — название, файл, «Просмотреть / Заменить / Удалить»; точная версия — в окне файла.
    expect(await viewerLink(user, await documentLine("Working instructions"), 4)).toBe(`/api/v1/files/${OLD_FILE}/content?version=4`);
    const dialog = await openDocument(user, "Working instructions");
    await user.upload(
      dialog.getByLabelText(chooseLabel(`${en.profileDocuments.file}: Organisation chart.pdf`)),
      pdf("Replacement.pdf"),
    );
    await dialog.findByText("Replacement.pdf");
    expect(dialog.queryByRole("link")).toBeNull();
    expect(dialog.queryByText("Organisation chart.pdf")).toBeNull();
    expect(api.writes).toEqual([]);
    expect(requestCount(api.requests, "POST", target)).toBe(1);
    await applyDocument(user);
    expect(within(await documentLine("Working instructions")).getByText(en.profileRecords.status.unsaved)).toBeTruthy();
    expect(api.writes).toEqual([]);
    await user.click(screen.getByRole("button", { name: en.profileEditor.save }));
    await screen.findByText(en.profileEditor.saved);
    expect(await viewerLink(user, await documentLine("Working instructions"), 1)).toBe(`/api/v1/files/${NEW_FILE}/content?version=1`);
    expect(api.writes).toEqual([{ editVersion: 3, data: { documents: [{ ...row, fileId: NEW_FILE }] } }]);
    expect(api.requests.mock.calls.some(([url]) => String(url).includes(`/files/${OLD_FILE}/versions`))).toBe(false);
  });

  it("removing a document during a deferred upload never attaches the late result to the next row", async () => {
    const upload = deferred<Response>();
    const first = documentRow(uuid(300), "First document");
    const second = documentRow(uuid(301), "Second document");
    const target = "/api/v1/profiles/own/sections/documents/files/document_file";
    const api = sectionApi<DocumentsRead, DocumentsWrite>("documents", documentsSection([first, second]), {
      [`POST ${target}`]: () => upload.promise,
    });
    const { user } = renderRoute("/profile/documents", { locale: "en" });
    // Загрузка начата в окне первой записи; окно закрыто без применения, запись удалена до ответа сервера.
    const dialog = await openDocument(user, "First document");
    await user.upload(dialog.getByLabelText(chooseLabel(en.profileDocuments.file)), pdf("Removed-row.pdf"));
    await user.click(dialog.getByRole("button", { name: en.portal.ui.cancel }));
    // Окно с идущей загрузкой «грязное»: закрытие требует подтверждения отказа от изменений.
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: en.portal.ui.discardChanges }));
    await waitForNoDialog();
    await user.click(within(await documentLine("First document")).getByRole("button", { name: en.profileView.deleteNamed.replace("{name}", "First document") }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: en.manufacturerProfileWorkspace.rowDelete }));
    await waitForNoDialog();
    expect(screen.queryByText("First document")).toBeNull();
    expect(await documentLine("Second document")).toBeTruthy();
    await act(async () => {
      upload.resolve(Response.json({ upload: completedFile(NEW_FILE, "Removed-row.pdf") }, { status: 201 }));
    });
    expect(screen.queryByText("Removed-row.pdf")).toBeNull();
    expect(requestCount(api.requests, "GET", `${target}/${NEW_FILE}`)).toBe(0);
    await user.click(screen.getByRole("button", { name: en.profileEditor.save }));
    await screen.findByText(en.profileEditor.saved);
    expect(api.writes).toEqual([{ editVersion: 3, data: { documents: [second] } }]);
  });

  it("an upload in a document's record window follows its stable identity, keeps its edited name and offers no reordering", async () => {
    const upload = deferred<Response>();
    const first = documentRow(uuid(300), "First document");
    const second = documentRow(uuid(301), "Second document");
    const target = "/api/v1/profiles/own/sections/documents/files/document_file";
    const api = sectionApi<DocumentsRead, DocumentsWrite>("documents", documentsSection([first, second]), {
      [`POST ${target}`]: () => upload.promise,
      [`GET ${target}/${NEW_FILE}`]: { body: { upload: file(NEW_FILE, { originalName: "Reordered.pdf" }) } },
    });
    const { user } = renderRoute("/profile/documents", { locale: "en" });
    await documentLine("First document");
    // Замечание владельца 06.12.2026: у документов нет стрелок порядка.
    expect(screen.queryByRole("button", { name: en.profileEditor.moveDown })).toBeNull();
    expect(screen.queryByRole("button", { name: en.profileEditor.moveUp })).toBeNull();
    const dialog = await openDocument(user, "First document");
    await user.upload(dialog.getByLabelText(chooseLabel(en.profileDocuments.file)), pdf("Reordered.pdf"));
    await user.type(dialog.getByRole("textbox", { name: en.profileDocuments.name }), " updated");
    expect((dialog.getByRole("button", { name: en.manufacturerProfileWorkspace.rowApply }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      upload.resolve(Response.json({ upload: completedFile(NEW_FILE, "Reordered.pdf") }, { status: 201 }));
    });
    expect(await dialog.findByText("Reordered.pdf")).toBeTruthy();
    await applyDocument(user);
    expect(within(await documentLine("First document updated")).getByText("Reordered.pdf")).toBeTruthy();
    expect(within(await documentLine("Second document")).queryByText("Reordered.pdf")).toBeNull();
    await user.click(screen.getByRole("button", { name: en.profileEditor.save }));
    await screen.findByText(en.profileEditor.saved);
    expect(api.writes[0].data).toEqual({
      documents: [{ ...first, customName: "First document updated", fileId: NEW_FILE }, second],
    });
  });

  it("an unbound completed candidate never polls or downloads before Save", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const target = "/api/v1/profiles/own/sections/personnel/files/organisation_chart";
    const api = sectionApi<PersonnelRead, PersonnelWrite>("personnel", personnelSection(), {
      [`POST ${target}`]: { status: 201, body: { upload: completedFile() } },
    });
    const { user } = renderRoute("/profile/personnel", { locale: "en" });
    await user.upload(
      await screen.findByLabelText(chooseLabel(en.profilePersonnel.organisationCharts)),
      pdf("New chart.pdf"),
    );
    await within(chartRegion()).findByText(en.profileAttachments.unsaved);
    expect(within(chartRegion()).queryByText(en.profileAttachments.state.unavailable)).toBeNull();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(requestCount(api.requests, "GET", `${target}/${NEW_FILE}`)).toBe(0);
    expect(within(chartRegion()).queryByRole("link")).toBeNull();
    expect(api.writes).toEqual([]);
  });

  it("a failed replacement upload leaves the old document binding and edited name intact", async () => {
    const row = documentRow(uuid(300), "Old document", OLD_FILE);
    const target = "/api/v1/profiles/own/sections/documents/files/document_file";
    const api = sectionApi<DocumentsRead, DocumentsWrite>("documents", documentsSection([row], [file(OLD_FILE)]), {
      [`POST ${target}`]: problem(422, "file_encrypted"),
    });
    const { user } = renderRoute("/profile/documents", { locale: "en" });
    const dialog = await openDocument(user, "Old document");
    await user.type(dialog.getByRole("textbox", { name: en.profileDocuments.name }), " updated");
    await user.upload(
      dialog.getByLabelText(chooseLabel(`${en.profileDocuments.file}: Organisation chart.pdf`)),
      pdf("Protected.pdf"),
    );
    expect(await dialog.findByText(en.profileAttachments.error.file_encrypted)).toBeTruthy();
    // Прежний файл остаётся привязан к записи.
    expect(dialog.getByText("Organisation chart.pdf")).toBeTruthy();
    await applyDocument(user);
    expect(await viewerLink(user, await documentLine("Old document updated"), 1)).toBe(`/api/v1/files/${OLD_FILE}/content?version=1`);
    await user.click(screen.getByRole("button", { name: en.profileEditor.save }));
    await screen.findByText(en.profileEditor.saved);
    expect(api.writes[0].data).toEqual({ documents: [{ ...row, customName: "Old document updated" }] });
  });

  it("history loads on expansion, keeps recorded old-version downloads and paginates independently of the current file (SME history component; not in the manufacturer section)", async () => {
    const current = file(OLD_FILE, { versionNumber: 3, versionId: uuid(503), originalName: "Current v3.pdf" });
    const historyPath = "/api/v1/profiles/own/sections/personnel/files/history";
    const api = sectionApi<PersonnelRead, PersonnelWrite>(
      "personnel",
      personnelSection({
        editable: { ...personnelEmpty, organisationChartIds: [OLD_FILE] },
        organisationCharts: [current],
      }),
      {
        [`GET ${historyPath}?offset=0&limit=50`]: {
          body: {
            total: 51,
            offset: 0,
            limit: 50,
            items: [
              {
                id: uuid(700),
                revisionId: uuid(20),
                editVersion: 1,
                recordedAt: "2026-11-14T06:00:00.000Z",
                file: file(OLD_FILE, { originalName: "Old v1.pdf" }),
              },
              {
                id: uuid(701),
                revisionId: uuid(20),
                editVersion: 2,
                recordedAt: "2026-11-15T06:00:00.000Z",
                file: file(OLD_FILE, {
                  versionNumber: 2,
                  versionId: uuid(502),
                  originalName: "Unavailable v2.pdf",
                  contentAvailable: false,
                  canDownload: false,
                }),
              },
            ],
          },
        },
        [`GET ${historyPath}?offset=50&limit=50`]: {
          body: {
            total: 51,
            offset: 50,
            limit: 50,
            items: [
              {
                id: uuid(702),
                revisionId: uuid(20),
                editVersion: 0,
                recordedAt: "2026-11-13T06:00:00.000Z",
                file: file(SECOND_FILE, { originalName: "Another old file.pdf" }),
              },
            ],
          },
        },
      },
    );
    // Замечание владельца 06.12.2026 (MAN-44): у производителя истории версий файлов в разделе нет; текущий файл —
    // строкой с «Просмотреть» и точной версией в окне файла.
    const route = renderRoute("/profile/personnel", { locale: "en" });
    await screen.findByText("Current v3.pdf");
    expect(screen.queryByText(en.profileAttachments.history)).toBeNull();
    expect(await viewerLink(route.user, chartRegion(), 3)).toBe(`/api/v1/files/${OLD_FILE}/content?version=3`);
    expect(requestCount(api.requests, "GET", historyPath)).toBe(0);
    cleanup();
    // Сам компонент истории (сохранён для других ролей) — отдельно.
    const { user } = renderRoute("/", { locale: "en", routes: [{ path: "/", element: <ProfileFileHistory kind="personnel" /> }] });
    await user.click(await screen.findByText(en.profileAttachments.history));
    await screen.findByText("Old v1.pdf");
    const history = screen.getByText(en.profileAttachments.history).closest<HTMLElement>(".portal-disclosure")!;
    expect(
      within(history)
        .getByRole("link", { name: downloadLabel(1) })
        .getAttribute("href"),
    ).toBe(`/api/v1/files/${OLD_FILE}/content?version=1`);
    expect(within(history).queryByRole("link", { name: downloadLabel(2) })).toBeNull();
    expect(within(history).getByText(en.profileAttachments.state.unavailable)).toBeTruthy();
    await user.click(within(history).getByRole("button", { name: en.profileRecords.next }));
    await within(history).findByText("Another old file.pdf");
    expect(
      within(history)
        .getByRole("link", { name: downloadLabel(1) })
        .getAttribute("href"),
    ).toBe(`/api/v1/files/${SECOND_FILE}/content?version=1`);
    expect(requestCount(api.requests, "GET", `${historyPath}?offset=50&limit=50`)).toBe(1);
  });

  it("a temporary history failure offers Retry (SME history component; not in the manufacturer section)", async () => {
    let failed = true;
    const current = file(OLD_FILE, { versionNumber: 3, versionId: uuid(503), originalName: "Current v3.pdf" });
    const historyPath = "/api/v1/profiles/own/sections/personnel/files/history";
    const api = sectionApi<PersonnelRead, PersonnelWrite>(
      "personnel",
      personnelSection({
        editable: { ...personnelEmpty, organisationChartIds: [OLD_FILE] },
        organisationCharts: [current],
      }),
      {
        [`GET ${historyPath}`]: () =>
          failed
            ? Response.json(
                { status: 503, code: "busy" },
                { status: 503, headers: { "content-type": "application/problem+json" } },
              )
            : Response.json({
                total: 1,
                offset: 0,
                limit: 50,
                items: [
                  {
                    id: uuid(700),
                    revisionId: uuid(20),
                    editVersion: 1,
                    recordedAt: "2026-11-14T06:00:00.000Z",
                    file: file(OLD_FILE, { originalName: "Old v1.pdf" }),
                  },
                ],
              }),
      },
    );
    const { user } = renderRoute("/", { locale: "en", routes: [{ path: "/", element: <ProfileFileHistory kind="personnel" /> }] });
    await user.click(await screen.findByText(en.profileAttachments.history));
    const history = screen.getByText(en.profileAttachments.history).closest<HTMLElement>(".portal-disclosure")!;
    await within(history).findByText(en.profileAttachments.historyError);
    failed = false;
    await user.click(within(history).getByRole("button", { name: en.profileAttachments.retry }));
    expect(await within(history).findByRole("link", { name: downloadLabel(1) })).toBeTruthy();
    expect(within(history).queryByText(en.profileAttachments.historyError)).toBeNull();
    expect(requestCount(api.requests, "GET", historyPath)).toBe(2);
    expect(api.writes).toEqual([]);
  });
});

it("MAN-32: cancel leaves a selected image local; accepting its title and category binds it only when saving the section", async () => {
  const target = "/api/v1/profiles/own/sections/production/files/production_photo";
  const api = sectionApi<ProductionRead,ProductionWrite>("production", productionSection(), {
    ["POST "+target]: {status:201,body:{upload:file(NEW_FILE,{originalName:"Exterior.png",mediaType:"image/png"})}},
  });
  const {user}=renderRoute("/profile/production",{locale:"en"});
  const open=async()=>{await user.click(await screen.findByRole("button",{name:en.profileProduction.addPhoto})); return within(screen.getByRole("dialog"));};
  let d=await open();
  const image=new File(["image"],"Exterior.png",{type:"image/png"});
  await user.upload(d.getByLabelText(en.profileProduction.photoFile,{exact:true}), image);
  await user.keyboard("{Escape}");
  const discard=within(screen.getByRole("alertdialog"));
  await user.click(discard.getByRole("button",{name:en.portal.ui.discardChanges}));
  expect(requestCount(api.requests,"POST",target)).toBe(0);
  d=await open();
  const apply=d.getByRole("button",{name:en.manufacturerProfileWorkspace.rowApply});
  await user.upload(d.getByLabelText(en.profileProduction.photoFile,{exact:true}),image);
  expect((apply as HTMLButtonElement).disabled).toBe(true);
  await user.type(d.getByRole("textbox",{name:new RegExp(en.profileProduction.photoTitle)}),"North entrance");
  await user.click(d.getByRole("radio",{name:en.profileView.photoOutside})); await user.click(apply);
  await screen.findByRole("button",{name:"Open photo: North entrance"});
  expect(requestCount(api.requests,"POST",target)).toBe(1);expect(api.writes).toHaveLength(0);
  await user.click(screen.getByRole("button",{name:en.profileEditor.save}));await screen.findByText(en.profileEditor.saved);
  expect(api.writes[0]?.data).toMatchObject({photoIds:[NEW_FILE],photoDetails:[{fileId:NEW_FILE,category:"outside",caption:"North entrance"}]});
});

it("edits gallery captions and categories in the versioned draft and requests only the opened image", async () => {
  const editable = { ...productionSection().data.editable, photoIds:[OLD_FILE,SECOND_FILE], photoDetails:[
    {fileId:OLD_FILE, category:"inside" as const,caption:"Old workshop"}, {fileId:SECOND_FILE,category:"plan" as const,caption:null}
  ] };
  const api = sectionApi<ProductionRead,ProductionWrite>("production", productionSection({editable,photos:[
    file(OLD_FILE,{originalName:"Workshop.png",mediaType:"image/png",versionNumber:4}),file(SECOND_FILE,{originalName:"Site.png",mediaType:"image/png",canDownload:false})
  ]}),{"GET /api/v1/profiles/own/sections/production/choices":{body:[]}});
  const {user}=renderRoute("/profile/production",{locale:"en"});
  const opener = await screen.findByRole("button",{name:"Open photo: Old workshop"});
  expect(screen.queryByRole("img",{name:"Old workshop"})).toBeNull();
  expect((screen.getByRole("button",{name:"Open photo: Site.png"}) as HTMLButtonElement).disabled).toBe(true);
  await user.click(opener);
  expect((await screen.findByRole("img",{name:"Old workshop"})).getAttribute("src")).toBe(`/api/v1/files/${OLD_FILE}/content?version=4`);
  await user.keyboard("{Escape}");
  const row = within(opener.closest("li")!);
  const caption=row.getByRole("textbox",{name:en.profileProduction.caption});
  await user.clear(caption); await user.type(caption,"North entrance");
  await user.click(row.getByRole("button",{name:en.profileProduction.category}));
  // Подписи категорий прототипа (`option.outside`, PP:450): «Exterior».
  await user.click(await screen.findByRole("option",{name:en.profileView.photoOutside}));
  expect(api.writes).toHaveLength(0);
  await user.click(screen.getByRole("button",{name:en.profileEditor.save})); await screen.findByText(en.profileEditor.saved);
  expect(api.writes[0]?.data.photoDetails).toEqual([{fileId:OLD_FILE,category:"outside",caption:"North entrance"},editable.photoDetails[1]]);
});

it("replaces one personnel chart in place, preserving other existing charts until Save", async () => {
  const target="/api/v1/profiles/own/sections/personnel/files/organisation_chart";
  const api = sectionApi<PersonnelRead,PersonnelWrite>("personnel",personnelSection({editable:{...personnelEmpty,organisationChartIds:[OLD_FILE,SECOND_FILE]},
    organisationCharts:[file(OLD_FILE,{originalName:"First.pdf"}),file(SECOND_FILE,{originalName:"Second.pdf"})]}),{
      [`POST ${target}`]:{body:{upload:completedFile(NEW_FILE,"Replacement.pdf")},status:201}});
  const {user}=renderRoute("/profile/personnel",{locale:"en"});
  const item=(await screen.findByText("Second.pdf")).closest("li")!;
  // «Заменить» у строки файла сотрудников (PP:503) — выбор файла на месте этой строки.
  expect(within(item).getByRole("button",{name:en.profileView.replace})).toBeTruthy();
  await user.upload(within(item).getByLabelText(chooseLabel(`${en.profilePersonnel.organisationCharts}: Second.pdf`)),pdf("Replacement.pdf"));
  await screen.findByText("Replacement.pdf");
  expect(api.writes).toHaveLength(0); expect(screen.getByText("First.pdf")).toBeTruthy();
  await user.click(screen.getByRole("button",{name:en.profileEditor.save})); await screen.findByText(en.profileEditor.saved);
  expect(api.writes[0]?.data.organisationChartIds).toEqual([OLD_FILE,NEW_FILE]);
});
