import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { meKey } from "@/lib/session";
import { OperatorTier3Products } from "@/features/agar-cdp/public";
import { readList, readOptions, readHistory } from "@/features/agar-cdp/api";
import { params } from "@/features/agar-cdp/data";
import { renderRoute } from "./support/render";
import { stubApi, problem } from "./support/api";
import {
  BASE,
  PROFILE,
  ORG,
  PRODUCT,
  RECORD,
  URL,
  NEW_TIME,
  TIME,
  file,
  me,
  page,
  product,
  row,
  setup,
  uuid,
  optionPage,
} from "./support/agar-cdp";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import kk from "../messages/kk.json";
const messages = { en: en.agarCdp, ru: ru.agarCdp, kk: kk.agarCdp };
async function editor(user: ReturnType<typeof setup>["user"]) {
  await user.click((await screen.findAllByRole("button", { name: en.agarCdp.openRecord }))[0]);
  return await screen.findByRole("region", { name: en.agarCdp.editor });
}
describe("AGAR / CDP reads", () => {
  for (const locale of ["en", "ru", "kk"] as const)
    it(`mounted actual lazy route ${locale}`, async () => {
      setup({ locale, whole: true });
      expect(await screen.findByText(messages[locale].privateHint)).not.toBeNull();
      expect(
        await screen.findAllByText(locale === "en" ? "Demo pressure vessels" : "Демо сосуды давления"),
      ).not.toHaveLength(0);
    });
  for (const role of ["manufacturer", "operator", "observer", "administrator"] as const)
    it(`${role} never requests private records`, async () => {
      const { fetch } = setup({ role });
      expect((await screen.findByRole("alert")).textContent).toContain(en.agarCdp.accessLost);
      expect(fetch.mock.calls.some(([url]) => String(url).includes(BASE))).toBe(false);
    });
  it("director sees immutable CDP and no form", async () => {
    const { user } = setup({
      role: "director",
      record: row({ kind: "cdp", source: "migration", recordedBy: null, recordedByName: null }),
    });
    await editor(user);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText(en.agarCdp.cdpRetained)).not.toBeNull();
    expect(screen.getAllByText("CDP").length).toBeGreaterThan(0);
  });
  it("same actor organization change hides the entire editor and cached report", async () => {
    const f = file(1),
      { user, queryClient } = setup({
        record: row({
          report: f,
          reportFileId: f.fileId,
          reportFileVersionId: f.versionId,
          reportFileVersionNumber: 1,
        }),
      });
    await editor(user);
    queryClient.setQueryData(meKey, { ...me("expert"), user: { ...me("expert").user, organizationId: uuid(999) } });
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(screen.queryByText(f.originalName!)).toBeNull();
  });
  it("terminal history refusal hides cached private record and file", async () => {
    const { user } = setup({ overrides: { [`GET ${BASE}/${RECORD}/history`]: problem(403, "forbidden") } });
    await user.click((await screen.findAllByRole("button", { name: en.agarCdp.history }))[0]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Demo hidden manufacturer")).toBeNull();
    expect(screen.queryByText("Demo internal comment")).toBeNull();
  });
  it("strict current/history scopes reject foreign normalized rows", async () => {
    stubApi({
      [`GET ${BASE}`]: { body: page([row({ organizationId: uuid(99) })]) },
      [`GET ${BASE}/${RECORD}/history`]: {
        body: {
          items: [
            {
              id: uuid(910),
              at: TIME,
              actorId: uuid(102),
              actorName: null,
              action: "agar_cdp.created",
              before: null,
              after: row({ profileId: uuid(99) }),
            },
          ],
          nextCursor: null,
        },
      },
    });
    await expect(readList(PROFILE)).rejects.toMatchObject({ status: 404 });
    await expect(readHistory({ profileId: PROFILE, organizationId: ORG }, RECORD, null)).rejects.toMatchObject({
      status: 404,
    });
  });
  it("selected exact descriptor is resolved independently of paged options", async () => {
    setup({
      entry: `${URL}?product=${PRODUCT}&productOffset=25`,
      overrides: {
        [`GET ${BASE}/product-options`]: (url) =>
          new Response(
            JSON.stringify({
              ...optionPage(
                url.searchParams.has("ids") ? [product({ isCurrent: false, descriptorSource: "retained" })] : [],
              ),
              offset: url.searchParams.has("ids") ? 0 : 25,
              total: url.searchParams.has("ids") ? 1 : 25,
              limit: url.searchParams.has("ids") ? 100 : 25,
            }),
            { headers: { "content-type": "application/json" } },
          ),
      },
    });
    expect((await screen.findAllByText("Demo pressure vessels")).length).toBeGreaterThan(0);
    // B-35 (SYS-05): a list of one page has no «Назад»/«Далее»; the only pager left is the product options' one.
    expect((screen.getAllByRole("button", { name: en.agarCdp.previous }).at(-1) as HTMLButtonElement).disabled).toBe(false);
  });
  it("selected descriptor response cannot substitute another identity", async () => {
    stubApi({
      [`GET ${BASE}/product-options`]: {
        body: { ...optionPage([product({ productLineIdentityId: uuid(990) })]), limit: 100 },
      },
    });
    await expect(readOptions({ profileId: PROFILE, organizationId: ORG }, { ids: [PRODUCT] })).rejects.toMatchObject({
      status: 404,
    });
  });
  it("removed descriptor displays honest fallback and retained history", async () => {
    const unavailable = product({
      nameEn: null,
      nameRu: null,
      isCurrent: false,
      descriptorSource: "unavailable",
      sectionRevisionId: null,
    });
    const { user } = setup({
      overrides: {
        [`GET ${BASE}/product-options`]: (url) =>
          new Response(
            JSON.stringify({ ...optionPage([unavailable]), limit: url.searchParams.has("ids") ? 100 : 25 }),
            { headers: { "content-type": "application/json" } },
          ),
      },
    });
    expect((await screen.findAllByText(en.agarCdp.removedProduct)).length).toBeGreaterThan(0);
    await editor(user);
    expect((screen.getByRole("textbox", { name: en.agarCdp.comment }) as HTMLTextAreaElement).value).toBe(
      "Demo internal comment",
    );
  });
  it("history presents full before/after with exact v1 and v2 file pins", async () => {
    const before = row({
        report: file(1),
        reportFileId: file(1).fileId,
        reportFileVersionId: file(1).versionId,
        reportFileVersionNumber: 1,
      }),
      after = row({
        updatedAt: NEW_TIME,
        status: "report_issued",
        report: file(2),
        reportFileId: file(2).fileId,
        reportFileVersionId: file(2).versionId,
        reportFileVersionNumber: 2,
      });
    const { user } = setup({
      overrides: {
        [`GET ${BASE}/${RECORD}/history`]: {
          body: {
            items: [
              {
                id: uuid(912),
                action: "agar_cdp.updated",
                at: NEW_TIME,
                actorId: uuid(102),
                actorName: "Demo later SME",
                before,
                after,
              },
            ],
            nextCursor: null,
          },
        },
      },
    });
    await user.click((await screen.findAllByRole("button", { name: en.agarCdp.history }))[0]);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Demo later SME", { exact: false });
    expect(
      within(dialog)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual([
      `/api/v1/files/${file(1).fileId}/content?version=1`,
      `/api/v1/files/${file(2).fileId}/content?version=2`,
    ]);
  });
  it.each(["?offset=1&offset=2", "?product=invalid", "?unknown=1", "?offset=-1", "?offset=01"])(
    "rejects invalid URL %s",
    (search) => {
      expect(params(new URLSearchParams(search)).valid).toBe(false);
    },
  );
  it("operator sees canonical tier3 product descriptor; observer receives no rendering", async () => {
    stubApi({ "GET /api/auth/me": { body: me("operator") } });
    renderRoute("/fixture", {
      locale: "en",
      routes: [
        {
          path: "/fixture",
          element: (
            <OperatorTier3Products
              value={[{ productLineIdentityId: PRODUCT, nameEn: "Demo qualifying vessel", nameRu: null }]}
            />
          ),
        },
      ],
    });
    expect(await screen.findByText("Demo qualifying vessel")).not.toBeNull();
  });
  it("observer does not expose an unexpected tier3 payload", async () => {
    stubApi({ "GET /api/auth/me": { body: me("observer") } });
    renderRoute("/fixture", {
      locale: "en",
      routes: [
        {
          path: "/fixture",
          element: (
            <OperatorTier3Products
              value={[{ productLineIdentityId: PRODUCT, nameEn: "Demo secret label", nameRu: null }]}
            />
          ),
        },
      ],
    });
    await waitFor(() => expect(screen.queryByText("Demo secret label")).toBeNull());
  });
});
