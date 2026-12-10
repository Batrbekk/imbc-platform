// Real routes and BFF requests: partial saves, readonly source values and contact editing.
import { type ContactsRead, type MainInformationRead, type SectionRead } from "@imbc/contracts";
import { formatPhone } from "@/portal/ui/validate";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { problem, stubApi, type ApiReply } from "./support/api";
import {
  contact,
  contactsSection,
  draftSectionMeta,
  mainSection,
  MANUFACTURER,
  overview,
  ownProfile,
  REGION_ID,
  regionChoices,
  ROLE_ID,
  roleChoices,
  SECOND_SITE_ID,
  SITE_ID,
} from "./support/profile-fixtures";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const t = en.profileEditor;
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

/** A small stateful BFF stub: saves and later GETs return the same stored section. */
function sectionApi<Data extends MainInformationRead | ContactsRead>(
  kind: "main_information" | "contacts",
  initial: SectionRead<Data>,
  options: { get?: ApiReply; put?: ApiReply; choices?: ApiReply; regions?: ApiReply; products?: ApiReply } = {},
) {
  let current = initial;
  const path = `/api/v1/profiles/own/sections/${kind}`;
  const writes: { editVersion: number; data: unknown }[] = [];
  const requests = stubApi({
    "GET /api/auth/me": { body: MANUFACTURER },
    "GET /api/v1/profiles/own": { body: ownProfile() },
    "GET /api/v1/profiles/own/sections": { body: overview() },
    "GET /api/v1/profiles/own/submission": () => Response.json({
      profileId: ownProfile().profileId,
      profileStatus: ownProfile().status,
      activeAssignmentId: null,
      hasUnsubmittedChanges: current.hasWorkingChanges,
    }),
    [`GET ${path}`]: options.get ?? (() => Response.json(current)),
    "GET /api/v1/profiles/own/sections/products": options.products ?? {body:{...draftSectionMeta("products"),data:{editable:{products:[]}}}},
    "GET /api/v1/dictionaries/region/choices": options.regions ?? { body: regionChoices },
    "GET /api/v1/dictionaries/contact_role/choices": options.choices ?? { body: roleChoices },
    [`PUT ${path}`]: (url, init) => {
      const write = JSON.parse(String(init?.body)) as { editVersion: number; data: unknown };
      writes.push(write);
      if (options.put)
        return typeof options.put === "function"
          ? options.put(url, init)
          : Response.json(options.put.body, { status: options.put.status ?? 200 });
      const savedData =
        kind === "main_information"
          ? {
              ...current.data,
              editable: {
                ...(write.data as MainInformationRead["editable"]),
                sites: (write.data as MainInformationRead["editable"]).sites.map((site, index) => ({
                  ...site,
                  identityId: site.identityId ?? (index === 0 ? SITE_ID : SECOND_SITE_ID),
                })),
              },
            }
          : write.data;
      current = {
        ...current,
        data: savedData as Data,
        editVersion: current.editVersion + 1,
        savedAt: "2026-11-16T06:00:00Z",
        revisionState: "working",
        hasWorkingChanges: current.profileStatus === "verified",
      };
      return Response.json(current);
    },
  });
  return {
    requests,
    writes,
    path,
    setState: (next: SectionRead<Data>) => {
      current = next;
    },
  };
}

const contactGroups = () => screen.getAllByRole("group", { name: /^Contact \d+$/ });
const valueOf = (input: HTMLElement) => (input as HTMLInputElement).value;
const disabled = (input: HTMLElement) => (input as HTMLInputElement | HTMLButtonElement).disabled;

describe("main information editor (MAN-06–12, MAN-40, MAN-45)", () => {
  it("external Main source waiting still refreshes every five seconds while file polling is removed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const initial = mainSection();
      initial.data.source = { state: "waiting", readAt: null, provenance: null };
      const api = sectionApi("main_information", initial);
      renderRoute("/profile/main-information", { locale: "en" });
      await screen.findByRole("textbox", { name: t.companyPhone });
      const reads = () => api.requests.mock.calls.filter(([url]) => String(url) === api.path).length;
      expect(reads()).toBe(1);
      await vi.advanceTimersByTimeAsync(4500);
      expect(reads()).toBe(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(reads()).toBe(2);
      api.setState(mainSection());
      await vi.advanceTimersByTimeAsync(5000);
      await waitFor(() => expect(reads()).toBe(3));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(reads()).toBe(3);
      expect(api.requests.mock.calls.filter(([url]) => String(url) === api.path)
        .map(([, init]) => new Headers(init?.headers).get("x-imbc-passive-read"))).toEqual([null, "1", "1"]);
      expect(api.requests.mock.calls.some(([url]) => String(url).includes("/files/"))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves the current draft before proceeding and stays on the section if saving fails",async()=>{
    for(const fail of [true,false]) {
      const api=sectionApi("main_information",mainSection(),fail?{put:problem(409,"section_changed")}:{});
      const {user,router}=renderRoute("/profile/main-information",{locale:"en"});
      await user.type(await screen.findByRole("textbox",{name:t.companyPhone}),"+77010000000");
      await user.click(screen.getByRole("button",{name:t.continueTo.replace("{section}",t.sections.contacts)}));
      await waitFor(()=>expect(api.writes).toHaveLength(1));
      if(fail) expect(router.state.location.pathname).toBe("/profile/main-information");
      else await waitFor(()=>expect(router.state.location.pathname).toBe("/profile/contacts"));
      cleanup();
    }
  });
  it("saves a partial Draft through the underscore API URL with only editable fields", async () => {
    const api = sectionApi("main_information", mainSection());
    const { user } = renderRoute("/profile/main-information", { locale: "en" });
    const phone = await screen.findByRole("textbox", { name: t.companyPhone });
    expect(disabled(screen.getByRole("button", { name: t.save }))).toBe(true);
    for (const bad of ["+7701000000", "+74951234567", "+442079460958", "+770100000001"]) {
      await user.clear(phone);
      await user.click(phone);
      await user.paste(bad);
      await user.click(screen.getByRole("button", { name: t.save }));
      expect(await screen.findByText(t.errors.company_phone_format)).toBeTruthy();
      expect(api.writes).toHaveLength(0);
    }
    await user.clear(phone);
    await user.type(phone, "+77010000000");
    await user.click(screen.getByRole("button", { name: t.save }));
    expect(await screen.findByText(t.saved)).toBeTruthy();
    expect(api.writes).toEqual([
      { editVersion: 3, data: { website: null, companyPhone: "+77010000000", contactEmail: null, sites: [] } },
    ]);
    const puts = api.requests.mock.calls.filter(([, init]) => init?.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(String(puts[0][0])).toBe("/api/v1/profiles/own/sections/main_information");
    expect(Object.keys(api.writes[0])).toEqual(["editVersion", "data"]);
    expect(Object.keys(api.writes[0].data as object).sort()).toEqual([
      "companyPhone",
      "contactEmail",
      "sites",
      "website",
    ]);
    expect(valueOf(screen.getByRole("textbox", { name: t.companyPhone }))).toBe("+7 (701) 000-00-00");
  });

  // P2-08 (QA 02.12.2026), MAN-11: a site is added and edited in a dialog — first the region, then one field
  // «Site city and address». Stored city and address stay intact until that field is edited.
  const sitesTable = () => screen.getByRole("table", { name: en.profileView.sites });
  const siteDialog = () => within(screen.getByRole("dialog"));
  const applySite = (user: ReturnType<typeof renderRoute>["user"]) =>
    user.click(siteDialog().getByRole("button", { name: en.manufacturerProfileWorkspace.rowApply }));
  const siteAction = async (user: ReturnType<typeof renderRoute>["user"], row: number, label: string) => {
    await user.click(within(within(sitesTable()).getAllByRole("row")[row + 1]!).getByRole("button"));
    await user.click(await screen.findByRole("menuitem", { name: label }));
  };

  // A-18, SYS-06: «Add site» requires the region and the city-and-address field; an empty or blank-only row is not added.
  it("A-18: refuses an empty site with the exact errors, focuses the region and adds nothing", async () => {
    const initial = mainSection();
    initial.data.editable = { website: null, companyPhone: "+442079460958", contactEmail: null,
      sites: [{ identityId: SITE_ID, address: "Existing address", city: "Алматы", regionId: REGION_ID }] };
    const api = sectionApi("main_information", initial);
    const { user } = renderRoute("/profile/main-information", { locale: "en" });
    await screen.findByRole("textbox", { name: t.companyPhone });
    await user.click(screen.getByRole("button", { name: t.addSite }));
    const dialog = siteDialog();
    const region = dialog.getByRole("button", { name: t.region });
    const location = dialog.getByRole("textbox", { name: t.siteLocation });
    await waitFor(() => expect(disabled(region)).toBe(false));
    for (const label of [t.region, t.siteLocation])
      expect(within(screen.getByRole("dialog")).getByText(label).textContent).toBe(label + " *");
    await user.type(location, "   ");
    await applySite(user);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(document.getElementById(region.getAttribute("aria-describedby")!)?.textContent).toBe(t.errors.site_region_required);
    expect(document.getElementById(location.getAttribute("aria-describedby")!)?.textContent).toBe(t.errors.site_location_required);
    await waitFor(() => expect(document.activeElement).toBe(region));
    expect(within(sitesTable()).getAllByRole("row")).toHaveLength(2);
    expect(api.writes).toHaveLength(0);
  });
  it("creates a second site and preserves both server-owned identities and values after leaving and reopening", async () => {
    const initial = mainSection();
    initial.data.editable = {
      website: null,
      companyPhone: "+77010000000",
      contactEmail: null,
      sites: [{ identityId: SITE_ID, address: "Existing address", city: "Алматы", regionId: REGION_ID }],
    };
    const api = sectionApi("main_information", initial);
    const { user, router } = renderRoute("/profile/main-information", { locale: "en" });
    await screen.findByRole("textbox", { name: t.companyPhone });
    // The saved city and address read as one value; there is no inline site form.
    expect(within(sitesTable()).getByText("Алматы, Existing address")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: t.siteLocation })).toBeNull();
    await user.click(screen.getByRole("button", { name: t.addSite }));
    const dialog = siteDialog();
    const region = dialog.getByRole("button", { name: t.region });
    const location = dialog.getByRole("textbox", { name: t.siteLocation });
    // The region comes first, then the single city-and-address field.
    expect(region.compareDocumentPosition(location) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(dialog.queryByRole("textbox", { name: t.city })).toBeNull();
    await waitFor(() => expect(disabled(region)).toBe(false));
    await user.click(region);
    await user.click(await screen.findByRole("option", { name: "Алматы" }));
    await user.type(location, "Алматы, Second address");
    await applySite(user);
    await user.click(screen.getByRole("button", { name: t.save }));
    await screen.findByText(t.saved);
    const firstWrite = api.writes[0].data as MainInformationRead["editable"];
    expect(firstWrite.sites).toEqual([
      { identityId: SITE_ID, address: "Existing address", city: "Алматы", regionId: REGION_ID },
      { identityId: null, address: "Алматы, Second address", city: null, regionId: REGION_ID },
    ]);
    await act(async () => {
      await router.navigate("/profile");
    });
    await screen.findByRole("navigation", { name: en.manufacturerProfileWorkspace.sections });
    await user.click(screen.getByRole("link", { name: new RegExp("^"+t.sections.main_information+",") }));
    await screen.findByRole("textbox", { name: t.companyPhone });
    expect(within(sitesTable()).getByText("Алматы, Existing address")).toBeTruthy();
    expect(within(sitesTable()).getByText("Алматы, Second address")).toBeTruthy();
    await siteAction(user, 1, en.manufacturerProfileWorkspace.rowEdit);
    const secondAddress = siteDialog().getByRole("textbox", { name: t.siteLocation });
    expect(valueOf(secondAddress)).toBe("Алматы, Second address");
    await user.clear(secondAddress);
    await user.type(secondAddress, "Алматы, Corrected second address");
    await applySite(user);
    await user.click(screen.getByRole("button", { name: t.save }));
    await screen.findByText(t.saved);
    const lastWrite = api.writes.at(-1)!.data as MainInformationRead["editable"];
    expect(lastWrite.sites.map((site) => site.identityId)).toEqual([SITE_ID, SECOND_SITE_ID]);
    expect(lastWrite.sites.map((site) => [site.city, site.address])).toEqual([
      ["Алматы", "Existing address"],
      [null, "Алматы, Corrected second address"],
    ]);
  });

  it("offers regions alphabetically in the interface language and opens an imported region-only site without errors", async () => {
    const initial = mainSection();
    // import-enrich: the site has a region and neither a city nor an address.
    initial.data.editable.sites = [{ identityId: SITE_ID, address: null, city: null, regionId: REGION_ID }];
    const regions = {
      ...regionChoices,
      items: [
        { id: SECOND_SITE_ID, code: "KZ-PAV", name: "Павлодарская область", parentCode: null },
        regionChoices.items[0]!,
        { id: ROLE_ID, code: "KZ-AKM", name: "Акмолинская область", parentCode: null },
      ],
      total: 3,
    };
    sectionApi("main_information", initial, { regions: { body: regions } });
    const { user } = renderRoute("/profile/main-information", { locale: "ru" });
    await screen.findByRole("textbox", { name: ru.profileEditor.companyPhone });
    const row = within(screen.getByRole("table", { name: ru.profileView.sites })).getAllByRole("row")[1]!;
    expect(await within(row).findByText("Алматы")).toBeTruthy();
    await user.click(within(row).getByRole("button"));
    await user.click(await screen.findByRole("menuitem", { name: ru.manufacturerProfileWorkspace.rowEdit }));
    const dialog = siteDialog();
    expect(valueOf(dialog.getByRole("textbox", { name: ru.profileEditor.siteLocation }))).toBe("");
    const region = dialog.getByRole("button", { name: ru.profileEditor.region });
    await waitFor(() => expect(disabled(region)).toBe(false));
    await user.click(region);
    // A-02 (пакет №2): регионов 20 — список с поиском, без пустого пункта-заглушки.
    const options = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(options).toEqual(["Акмолинская область", "Алматы", "Павлодарская область"]);
  });

  it.each(["rejected", "working"] as const)(
    "MFR-01 (wave 2): a profile returned for revision (%s section) keeps «Email для входа» read-only in the legal card",
    async (revisionState) => {
      const initial = mainSection({ profileStatus: "returned", revisionState });
      stubApi({
        "GET /api/auth/me": { body: MANUFACTURER },
        "GET /api/v1/profiles/own": { body: ownProfile({ status: "returned", tier: null }) },
        "GET /api/v1/profiles/own/sections": { body: overview({ profileStatus: "returned" }) },
        "GET /api/v1/profiles/own/submission": {
          body: { profileId: ownProfile().profileId, profileStatus: "returned", activeAssignmentId: null, hasUnsubmittedChanges: false },
        },
        "GET /api/v1/profiles/own/sections/main_information": { body: initial },
        "GET /api/v1/dictionaries/region/choices": { body: regionChoices },
      });
      renderRoute("/profile/main-information", { locale: "ru" });
      const legal = await screen.findByRole("region", { name: ru.profileView.legal });
      expect(within(legal).getByText(ru.profileView.loginEmail)).toBeTruthy();
      expect(within(legal).getByText(initial.data.loginEmail!)).toBeTruthy();
      expect(within(legal).getByText(ru.profileView.loginHint)).toBeTruthy();
      expect(within(legal).queryAllByRole("textbox")).toHaveLength(0);
    },
  );

  it.each([
    ["en", en],
    ["ru", ru],
    ["kk", kk],
  ] as const)("shows readonly full source values in %s without an Adata widget request", async (locale, messages) => {
    const initial = mainSection();
    const api = sectionApi("main_information", initial);
    renderRoute("/profile/main-information", { locale });
    // PP:458: «Юридические сведения» card of the prototype.
    const legal = await screen.findByRole("region", { name: messages.profileView.legal });
    for (const value of [
      initial.data.bin,
      initial.data.loginEmail,
      initial.data.legalInformation.legalName,
      initial.data.legalInformation.alternativeName,
      initial.data.legalInformation.directorFullName,
      ...initial.data.legalInformation.founders,
    ]) {
      expect(within(legal).getByText(value!)).toBeTruthy();
    }
    expect(within(legal).getByText("01120")).toBeTruthy();
    expect(within(legal).getByText("01120").parentElement?.textContent).toBe("01120 — Выращивание риса");
    expect(within(legal).getByText("28220")).toBeTruthy();
    expect(within(legal).getByText(messages.profileView.adataHint)).toBeTruthy();
    expect(within(legal).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(legal).queryAllByRole("checkbox")).toHaveLength(0);
    expect(api.requests.mock.calls.some(([url]) => String(url).includes("/adata"))).toBe(false);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    await waitFor(() =>
      expect(document.title).toBe(`${messages.profileEditor.sections.main_information} · ${messages.common.appName}`),
    );
    expect(document.querySelectorAll("title")).toHaveLength(1);
  });

  it("Verified opens read-only with wrapped complete values, requires Edit profile in the sidebar and keeps editing after Save draft", async () => {
    const initial = mainSection({ profileStatus: "verified", revisionState: "verified" });
    initial.data.editable = {
      website: null,
      companyPhone: "+442079460958",
      contactEmail: null,
      sites: [
        { identityId: SITE_ID, address: "Тестовая производственная площадка, 1", city: "Алматы", regionId: REGION_ID },
      ],
    };
    initial.completeness = { percent: 100, missing: [] };
    const api = sectionApi("main_information", initial);
    const { user } = renderRoute("/profile/main-information", { locale: "en" });
    // PP:267: the read view shows values (Property) and a sites table, no fields.
    const view = await screen.findByRole("article", { name: en.profileEditor.sections.main_information });
    // The phone is formatted as in the prototype (UI.formatPhone).
    await within(view).findByText(formatPhone("+442079460958"));
    expect(within(view).queryAllByRole("textbox")).toHaveLength(0);
    const sites = within(view).getByRole("table");
    expect(within(sites).getByRole("columnheader", { name: en.profileView.siteAddress })).toBeTruthy();
    expect(within(sites).getByText("Алматы, Тестовая производственная площадка, 1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: t.save })).toBeNull();
    // MAN-45, prototype PP:577: «Edit profile» is the primary action of the sidebar, not of the section.
    const sidebar = document.querySelector<HTMLElement>(".mfr-profile-sidebar")!;
    const article = document.getElementById("manufacturer-profile-active")!;
    expect(within(article).queryByRole("button", { name: t.edit })).toBeNull();
    await user.click(within(sidebar).getByRole("button", { name: t.edit }));
    expect(within(sidebar).queryByRole("button", { name: t.edit })).toBeNull();
    expect(within(sidebar).getByRole("button", { name: en.profileSubmission.send })).toBeTruthy();
    const phone = screen.getByRole("textbox", { name: t.companyPhone });
    expect(disabled(phone)).toBe(false);
    await user.clear(phone);
    await user.type(phone, "+77271234567");
    await user.click(screen.getByRole("button", { name: t.save }));
    await screen.findByText(t.saved);
    // «Save draft» keeps the edit mode, as in the prototype, so the changes can be sent next.
    const savedPhone = screen.getByRole("textbox", { name: t.companyPhone }) as HTMLTextAreaElement;
    expect(savedPhone.value).toBe("+7 (727) 123-45-67");
    expect(disabled(savedPhone)).toBe(false);
    await user.click(screen.getByRole("button", { name: t.cancel }));
    expect(await within(sidebar).findByRole("button", { name: t.edit })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: t.companyPhone })).toBeNull();
    expect(screen.getByText(formatPhone("+77271234567"))).toBeTruthy();
    expect(api.writes).toHaveLength(1);
  });

  it("DES-04: an empty field from a confirmed response uses the same dash as the profile preview", async () => {
    const initial=mainSection(); initial.data.source={state:"received",readAt:"2026-11-12T00:00:00Z",provenance:null};
    initial.data.legalInformation.legalForm=null;
    // Share the live section fixture with the other source-state scenarios.
    const api=sectionApi("main_information", initial); renderRoute("/profile/main-information",{locale:"en"});
    const label=await screen.findByText(en.profileView.legalForm);
    expect(label.parentElement?.querySelector(".catalogue-missing")?.textContent).toBe("—");
    expect(api.writes).toEqual([]);
  });

  it("source unavailability is explicit and still allows editable partial data to be saved", async () => {
    const initial = mainSection();
    initial.data.source = { state: "unavailable", readAt: null, provenance: null };
    initial.data.legalInformation = {
      legalName: null,
      alternativeName: null,
      legalForm: null,
      directorFullName: null,
      stateRegisteredOn: null,
      legalAddress: null,
      founders: [],
      oked: [],
    };
    const api = sectionApi("main_information", initial);
    const { user } = renderRoute("/profile/main-information", { locale: "en" });
    expect(await screen.findByText(t.sourceUnavailable)).toBeTruthy();
    const legal = screen.getByRole("region", { name: en.profileView.legal });
    // DES-04: an unavailable data source cannot establish that a field is empty.
    expect(within(legal).queryByText(en.profileView.legalName)).toBeNull();
    expect(within(legal).queryByText(en.portal.ui.notSpecified)).toBeNull();
    await user.type(screen.getByRole("textbox", { name: t.companyPhone }), "+77010000000");
    await user.click(screen.getByRole("button", { name: t.save }));
    await screen.findByText(t.saved);
    expect(api.writes).toHaveLength(1);
    expect(screen.getByText(t.sourceUnavailable)).toBeTruthy();
  });

  it("shows the specific used-site error and retains the rest of the draft after a failed removal", async () => {
    const initial = mainSection();
    initial.data.editable.sites = [{ identityId: SITE_ID, address: "Used site", city: "Алматы", regionId: REGION_ID }];
    const api = sectionApi("main_information", initial, {
      put: () =>
        Response.json(
          {
            type: "about:blank",
            title: "validation",
            status: 400,
            code: "validation",
            errors: [{ path: "sites", code: "site_in_use" }],
          },
          { status: 400, headers: { "content-type": "application/problem+json" } },
        ),
    });
    const { user } = renderRoute("/profile/main-information", { locale: "en" });
    const phone = await screen.findByRole("textbox", { name: t.companyPhone });
    await user.type(phone, "+77010000000");
    await siteAction(user, 0, en.manufacturerProfileWorkspace.rowDelete);
    expect(screen.getByRole("alertdialog", { name: en.manufacturerProfileWorkspace.deleteTitle })).toBeTruthy();
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: en.manufacturerProfileWorkspace.rowDelete }));
    await user.click(screen.getByRole("button", { name: t.save }));
    expect(await screen.findByText(t.errors.site_in_use)).toBeTruthy();
    expect(valueOf(phone)).toBe("+7 (701) 000-00-00");
    expect(screen.queryByRole("table", { name: en.profileView.sites })).toBeNull();
    expect((api.writes[0].data as MainInformationRead["editable"]).sites).toEqual([]);
    expect(disabled(screen.getByRole("button", { name: t.save }))).toBe(false);
  });

  it("MAN-11: a failed product lookup never offers to delete a saved site", async () => {
    const initial=mainSection();
    initial.data.editable.sites=[{identityId:SITE_ID,address:"Used site",city:null,regionId:REGION_ID}];
    const api=sectionApi("main_information",initial,{products:{status:503,body:{code:"unavailable"}}});
    const {user}=renderRoute("/profile/main-information",{locale:"en"});
    await screen.findByText(t.siteLinksLoadError);
    const row=screen.getByRole("row",{name:/Used site/});
    await user.click(within(row).getByRole("button"));
    expect(await screen.findByRole("menuitem",{name:en.manufacturerProfileWorkspace.rowEdit})).toBeTruthy();
    expect(screen.queryByRole("menuitem",{name:en.manufacturerProfileWorkspace.rowDelete})).toBeNull();
    expect(api.writes).toHaveLength(0);
  });

  // PP:1087, PP:807 (live parity 07.12.2026, item 3): a site row offers «Edit» and «Delete» only; a site named by a
  // product line opens «Site is linked to a product» with one «Close» and writes nothing (MAN-11).
  it("site menu has no View, and a site used by a product cannot be deleted", async () => {
    const initial = mainSection();
    initial.data.editable.sites = [
      { identityId: SITE_ID, address: "Used site", city: null, regionId: REGION_ID },
      { identityId: SECOND_SITE_ID, address: "Free site", city: null, regionId: REGION_ID },
    ];
    const api = sectionApi("main_information", initial);
    // Only the product links matter here: the main form reads which saved sites the products section names.
    const products = { ...draftSectionMeta("products"), data: { editable: { products: [{ kind: "manual", productionSiteIdentityId: SITE_ID }] } } };
    const handlers = api.requests.getMockImplementation()!;
    api.requests.mockImplementation(async (input, init) =>
      String(input).endsWith("/api/v1/profiles/own/sections/products") ? Response.json(products) : handlers(input, init),
    );
    const { user } = renderRoute("/profile/main-information", { locale: "en" });
    await screen.findByRole("textbox", { name: t.companyPhone });
    const w = en.manufacturerProfileWorkspace;
    const table = await screen.findByRole("table", { name: en.profileView.sites });
    await user.click(within(table).getAllByRole("button")[0]!);
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([w.rowEdit, w.rowDelete]);
    await waitFor(() =>
      expect(api.requests.mock.calls.some(([url]) => String(url).endsWith("/sections/products"))).toBe(true),
    );
    await user.click(screen.getByRole("menuitem", { name: w.rowDelete }));
    const blocked = within(await screen.findByRole("alertdialog", { name: t.siteInUse }));
    expect(blocked.getByText(t.siteInUseDetail)).toBeTruthy();
    expect(blocked.getAllByRole("button").map((button) => button.textContent)).toEqual(
      expect.not.arrayContaining([w.rowDelete]),
    );
    await user.click(blocked.getByRole("button", { name: en.portal.ui.close }));
    expect(within(table).getByText("Used site")).toBeTruthy();
    await siteAction(user, 1, w.rowDelete);
    await user.click(within(screen.getByRole("alertdialog", { name: w.deleteTitle })).getByRole("button", { name: w.rowDelete }));
    expect(within(table).queryByText("Free site")).toBeNull();
    expect(api.writes).toHaveLength(0);
  });

  it("keeps the fields available without repeating the general missing-fields list", async () => {
    sectionApi(
      "main_information",
      mainSection({
        completeness: {
          percent: 0,
          missing: [
            { path: "sites", code: "required" },
            { path: "companyPhone", code: "required" },
          ],
        },
      }),
    );
    renderRoute("/profile/main-information", { locale: "en" });
    await screen.findByRole("textbox", { name: t.companyPhone });
    expect(screen.queryByText(t.missingTitle)).toBeNull();
  });
});

describe("contacts editor (MAN-13–15, MAN-40)", () => {
  const w=en.manufacturerProfileWorkspace;
  type User = ReturnType<typeof renderRoute>["user"];
  const action=async(user:User,index:number,label:string)=>{
    const group=await screen.findByRole("group",{name:`Contact ${index+1}`});
    await user.click(within(group).getByRole("button"));
    await user.click(await screen.findByRole("menuitem",{name:label}));
  };
  const edit=(user:User,index=0)=>action(user,index,w.rowEdit);
  const apply=async(user:User)=>user.click(within(screen.getByRole("dialog")).getByRole("button",{name:w.rowApply}));
  const save=async(user:User)=>user.click(screen.getByRole("button",{name:t.save}));
  const input=(name:string)=>screen.getByRole("textbox",{name});
  // PP:1084, PP:807 (live parity 07.12.2026, item 2): the row menu is «View», «Edit», «Delete» (no reordering); delete
  // asks «Delete this entry?» with «Cancel» and «Delete».
  it("adds a complete contact, offers View/Edit/Delete only, cancels a deletion and confirms the selected row", async()=>{
    const api=sectionApi("contacts",contactsSection({contacts:[contact(1,{fullName:"Existing"})]}));
    const {user}=renderRoute("/profile/contacts",{locale:"en"});await edit(user);
    expect(screen.getByRole("dialog",{name:t.editContact})).toBeTruthy();
    // B-30: «Должность» — поле с подсказками (combobox), своё значение по-прежнему принимается.
    const position=()=>screen.getByRole("combobox",{name:t.position});
    await user.clear(position());await user.type(position(),"Инженер");await apply(user);
    await user.click(screen.getByRole("button",{name:t.addContact}));await user.type(input(t.fullName),"Second");
    await user.click(screen.getByRole("radio",{name:"Technical"}));await user.type(position(),"Buyer");
    await user.type(input(t.email),"second@demo.local");await user.type(input(t.phone),"87001112233");await apply(user);
    const group=await screen.findByRole("group",{name:"Contact 2"});await user.click(within(group).getByRole("button"));
    expect((await screen.findAllByRole("menuitem")).map((item)=>item.textContent)).toEqual([w.rowView,w.rowEdit,w.rowDelete]);
    await user.keyboard("{Escape}");
    const table=screen.getByRole("table");expect(within(table).getAllByRole("row").slice(1).map((row)=>row.firstElementChild?.textContent)).toEqual(["Existing","Second"]);
    await action(user,0,w.rowDelete);
    const confirm=within(screen.getByRole("alertdialog",{name:w.deleteTitle}));
    expect(confirm.getByText(w.deleteDetail.replace("{name}","Existing"))).toBeTruthy();
    await user.click(confirm.getByRole("button",{name:en.portal.ui.cancel}));
    expect(within(table).getByText("Existing")).toBeTruthy(); await action(user,0,w.rowDelete);
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button",{name:w.rowDelete}));
    expect(api.writes).toHaveLength(0);await save(user);await screen.findByText(t.saved);
    expect((api.writes[0].data as ContactsRead).contacts).toEqual([
      {fullName:"Second",position:"Buyer",email:"second@demo.local",phone:"+77001112233",roleId:ROLE_ID,isFocalPoint:false},
    ]);
  });
  it.each([
    ["email", " PERSON1@DEMO.LOCAL ", "duplicate_email"],
    ["phone", "+77012345678", "duplicate_phone"],
    ["phone", "+44 20 7946 0001", "phone_format"],
    ["email", "bad-address", "email_format"],
    ["phone", "12345", "phone_format"],
  ] as const)("retains invalid %s in its entry panel: %s",async(field,value,error)=>{
    const api=sectionApi("contacts",contactsSection({contacts:[contact(1,{phone:"+77012345678"}),contact(2)]}));const {user}=renderRoute("/profile/contacts",{locale:"en"});await edit(user,1);
    const el=input(t[field]);await user.clear(el);await user.type(el,value);const typed=valueOf(el);await apply(user);
    const message=await screen.findByText(t.errors[error]);expect(valueOf(el)).toBe(typed);expect(el.getAttribute("aria-invalid")).toBe("true");
    expect(el.getAttribute("aria-describedby")).toBe(message.id);expect(api.writes).toHaveLength(0);
  });
  // P2-13 (QA 02.12.2026): the phone follows the +7 mask on typing and paste and is saved as E.164; the focal-point
  // mark reads «Primary contact for communication»; a Cyrillic email is still refused next to the field.
  it("masks 87001234567 and a pasted 77001234567, saves E.164 and keeps the Cyrillic email refusal",async()=>{
    const api=sectionApi("contacts",contactsSection());const {user}=renderRoute("/profile/contacts",{locale:"en"});await edit(user,1);
    const focalBox=within(screen.getByRole("dialog")).getByRole("checkbox",{name:t.focalPoint});
    expect(document.getElementById(focalBox.getAttribute("aria-describedby")!)?.textContent).toBe(t.focalPointHint);
    expect(t.focalPoint).toBe("Primary contact for communication");
    expect(ru.profileEditor.focalPoint).toBe("Основной контакт для связи");
    const phone=input(t.phone);expect(phone.getAttribute("placeholder")).toBe("+7 (___) ___-__-__");
    await user.clear(phone);await user.type(phone,"87001234567");expect(valueOf(phone)).toBe("+7 (700) 123-45-67");
    await user.clear(phone);await user.click(phone);await user.paste("77001234568");expect(valueOf(phone)).toBe("+7 (700) 123-45-68");
    const mail=input(t.email);await user.clear(mail);await user.type(mail,"тест@example.local");await apply(user);
    const message=await screen.findByText(t.errors.email_format);expect(mail.getAttribute("aria-describedby")).toBe(message.id);
    expect(api.writes).toHaveLength(0);
    await user.clear(mail);await user.type(mail,"second@example.local");await apply(user);await save(user);await screen.findByText(t.saved);
    expect((api.writes[0].data as ContactsRead).contacts[1]).toMatchObject({phone:"+77001234568",email:"second@example.local"});
    expect(within(screen.getByRole("table")).getByText("+7 (700) 123-45-68")).toBeTruthy();
  });
  it("requires an explicit focal-point switch, retaining the first until changed",async()=>{
    const api=sectionApi("contacts",contactsSection());const {user}=renderRoute("/profile/contacts",{locale:"en"});await edit(user,1);
    const focal=()=>screen.getByRole("checkbox",{name:t.focalPoint});await user.click(focal());
    const msg=await screen.findByText(t.errors.multiple_focal_points);expect(focal().getAttribute("aria-describedby")).toContain(msg.id);
    expect((focal() as HTMLInputElement).checked).toBe(false);await user.keyboard("{Escape}");
    await edit(user,0);expect((focal() as HTMLInputElement).checked).toBe(true);await user.click(focal());await apply(user);
    await edit(user,1);await user.click(focal());await apply(user);await save(user);await screen.findByText(t.saved);
    expect((api.writes[0].data as ContactsRead).contacts.map(row=>row.isFocalPoint)).toEqual([false,true,false]);
  });
  it("supports more than fifty contacts and another row",async()=>{
    const api=sectionApi("contacts",contactsSection({contacts:Array.from({length:51},(_,i)=>contact(i+1))}));const {user}=renderRoute("/profile/contacts",{locale:"en"});
    await screen.findByRole("table");expect(contactGroups()).toHaveLength(51);await user.click(screen.getByRole("button",{name:t.addContact}));await user.type(input(t.fullName),"New contact");
    await user.click(screen.getByRole("radio",{name:"Technical"}));await user.type(screen.getByRole("combobox",{name:t.position}),"Buyer");
    await user.type(input(t.email),"new@demo.local");await user.type(input(t.phone),"87009998877");
    await apply(user);await save(user);await screen.findByText(t.saved);
    expect((api.writes[0].data as ContactsRead).contacts[51]).toEqual({fullName:"New contact",position:"Buyer",email:"new@demo.local",phone:"+77009998877",roleId:ROLE_ID,isFocalPoint:false});
  });
  // A-17, SYS-06, PP:155 (live parity 07.12.2026, item 1): «Add contact» asks for the full name, role, job title, email and
  // phone in the prototype's order; each cause is under its field, the first invalid field is focused and the window stays
  // open with the typed values. The role is one of the dictionary values — no «Select a value» option.
  it("A-17: refuses an empty contact with errors under the fields and keeps the dialog and typed values",async()=>{
    for(const locale of ["en","ru","kk"] as const){
      const m={en,ru,kk}[locale].profileEditor;
      const api=sectionApi("contacts",contactsSection());const {user}=renderRoute("/profile/contacts",{locale});
      await user.click(await screen.findByRole("button",{name:m.addContact}));
      const dialog=within(screen.getByRole("dialog")),name=dialog.getByRole("textbox",{name:m.fullName});
      expect(name.closest(".form-field")?.querySelector("label")?.textContent).toBe(m.fullName+" *");
      expect(name.getAttribute("aria-required")).toBe("true");
      await user.click(dialog.getByRole("button",{name:{en,ru,kk}[locale].manufacturerProfileWorkspace.rowApply}));
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(name.getAttribute("aria-invalid")).toBe("true");
      expect(document.getElementById(name.getAttribute("aria-describedby")!)?.textContent).toBe(m.errors.field_required);
      expect(name.getAttribute("placeholder")).toBe(m.fullNameExample);
      const mail=dialog.getByRole("textbox",{name:m.email}),phone=dialog.getByRole("textbox",{name:m.phone});
      for(const field of [mail,phone,dialog.getByRole("radiogroup",{name:m.role}),dialog.getByRole("combobox",{name:m.position})]){
        expect(field.getAttribute("aria-invalid")).toBe("true");
        expect(document.getElementById(field.getAttribute("aria-describedby")!)?.textContent).toBe(m.errors.field_required);
      }
      expect(dialog.getAllByRole("radio").map((radio)=>radio.closest("label")?.textContent)).toEqual(["Technical"]);
      // PP:155: ФИО, Роль, Должность, Email, Телефон, Основной контакт — в этом порядке, одной колонкой.
      expect([...screen.getByRole("dialog").querySelectorAll("form > .form-field > label, form > fieldset > legend, form label.mfr-primary-contact strong")]
        .map((node)=>node.textContent)).toEqual([m.fullName+" *",m.role+" *",m.position+" *",m.email+" *",m.phone+" *",m.focalPoint]);
      await waitFor(()=>expect(document.activeElement).toBe(name));
      await user.type(dialog.getByRole("combobox",{name:m.position}),"Zeta QA");
      await user.click(dialog.getByRole("button",{name:{en,ru,kk}[locale].manufacturerProfileWorkspace.rowApply}));
      expect(valueOf(dialog.getByRole("combobox",{name:m.position}))).toBe("Zeta QA");
      expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(4);expect(api.writes).toHaveLength(0);
      cleanup();
    }
  });
  it("loads role labels asynchronously, never displays a UUID and saves the selected dictionary role",async()=>{
    const pending=deferred<Response>();const api=sectionApi("contacts",contactsSection({contacts:[contact(1,{roleId:null})]}),{choices:()=>pending.promise.then(r=>r.clone())});
    const {user}=renderRoute("/profile/contacts",{locale:"en"});await edit(user);
    expect(screen.queryByText(ROLE_ID)).toBeNull();expect(screen.queryByRole("radio",{name:"Technical"})).toBeNull();
    await act(async()=>pending.resolve(Response.json(roleChoices)));await user.click(await screen.findByRole("radio",{name:"Technical"}));
    await apply(user);await save(user);await screen.findByText(t.saved);expect((api.writes[0].data as ContactsRead).contacts[0].roleId).toBe(ROLE_ID);
  });
  it("retries unavailable roles without dropping an edited name",async()=>{
    let unavailable=true;const api=sectionApi("contacts",contactsSection({contacts:[contact(1,{roleId:null})]}),{choices:()=>unavailable?Response.json({code:"unavailable"},{status:503}):Response.json(roleChoices)});
    const {user}=renderRoute("/profile/contacts",{locale:"en"});await edit(user);await screen.findByText(t.referenceLoadError);await user.clear(input(t.fullName));await user.type(input(t.fullName),"Keep name");
    unavailable=false;await user.click(screen.getByRole("button",{name:t.retry}));await user.click(await screen.findByRole("radio",{name:"Technical"}));
    expect(valueOf(input(t.fullName))).toBe("Keep name");await apply(user);await save(user);await screen.findByText(t.saved);
    expect((api.writes[0].data as ContactsRead).contacts[0]).toMatchObject({fullName:"Keep name",roleId:ROLE_ID});
  });
  it.each([0,1,2,3])("shows only the missing contact count for %i contacts",async(n)=>{
    sectionApi("contacts",contactsSection({contacts:Array.from({length:n},(_,i)=>contact(i+1))}));
    renderRoute("/profile/contacts",{locale:"en"});await screen.findByRole("button",{name:t.addContact});
    expect(screen.queryByText(t.missingTitle)).toBeNull();
    expect(screen.queryByText(t.contactsRemaining.replace("{number}",String(3-n)))!==null).toBe(n<3);
  });
  it("retains the version from when row editing began across a background refetch",async()=>{
    const api=sectionApi("contacts",contactsSection(),{put:problem(409,"section_changed")});
    const {user,queryClient}=renderRoute("/profile/contacts",{locale:"en"});await edit(user);
    await user.clear(input(t.fullName));await user.type(input(t.fullName),"Local edit for first row");
    api.setState(contactsSection({contacts:[contact(2),contact(1)]},{editVersion:4}));
    await act(async()=>{await queryClient.invalidateQueries({queryKey:["profile","sections","contacts"]});});
    await apply(user);await save(user);await screen.findByText(t.errors.section_changed);
    expect(api.writes[0].editVersion).toBe(3);
    expect((api.writes[0].data as ContactsRead).contacts[0]).toMatchObject({fullName:"Local edit for first row",email:contact(1).email});
  });
  it.each([[500,"internal"],[409,"section_changed"]] as const)("retains the applied row when the server returns %s",async(status,code)=>{
    const api=sectionApi("contacts",contactsSection(),{put:problem(status,code)});const {user}=renderRoute("/profile/contacts",{locale:"en"});await edit(user);
    await user.clear(input(t.fullName));await user.type(input(t.fullName),"My local edit");await apply(user);
    api.setState(contactsSection({contacts:[contact(1,{fullName:"Newer server edit"}),contact(2),contact(3)]},{editVersion:4}));
    await save(user);await screen.findByText(t.errors[code]);expect(screen.getByText("My local edit")).toBeTruthy();expect(api.writes).toHaveLength(1);
    if(status===409){await user.click(screen.getByRole("button",{name:t.reloadReplace}));await screen.findByText("Newer server edit");expect(screen.queryByText("My local edit")).toBeNull();}
    else expect(disabled(screen.getByRole("button",{name:t.save}))).toBe(false);
  });
  it("asks before abandoning a staged row; applied local changes still guard navigation without a PUT",async()=>{
    const api=sectionApi("contacts",contactsSection());const {user,router}=renderRoute("/profile/contacts",{locale:"en"});await edit(user);
    await user.clear(input(t.fullName));await user.type(input(t.fullName),"Staged name");await user.keyboard("{Escape}");
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button",{name:en.portal.ui.keepEditing}));
    expect(valueOf(input(t.fullName))).toBe("Staged name");await apply(user);
    const link=screen.getByRole("link",{name:new RegExp("^"+t.sections.main_information+",")});await user.click(link);
    await user.click(within(await screen.findByRole("alertdialog",{name:t.unsavedTitle})).getByRole("button",{name:t.stay}));
    expect(screen.getByText("Staged name")).toBeTruthy();await user.click(link);
    await user.click(within(await screen.findByRole("alertdialog",{name:t.unsavedTitle})).getByRole("button",{name:t.discard}));
    await waitFor(()=>expect(router.state.location.pathname).toBe("/profile/main-information"));expect(api.writes).toHaveLength(0);
  });
});
