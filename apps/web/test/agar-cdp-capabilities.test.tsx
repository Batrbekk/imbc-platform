import { screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { OwnAgarCdpStatuses } from "@/features/agar-cdp/public";
import { readOwnStatuses } from "@/features/agar-cdp/api";
import { meKey } from "@/lib/session";
import { renderRoute } from "./support/render";
import { stubApi } from "./support/api";
import {
  BASE,
  PROFILE,
  PRODUCT,
  RECORD,
  file,
  me,
  page,
  product,
  row,
  setup,
  uuid,
  optionPage,
} from "./support/agar-cdp";
import { ownProfile } from "./support/profile-fixtures";
import en from "../messages/en.json";
const t = en.agarCdp,
  json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function open(user: ReturnType<typeof setup>["user"]) {
  await user.click((await screen.findAllByRole("button", { name: t.openRecord }))[0]);
  await screen.findByRole("region", { name: t.editor });
}
describe("AGAR fresh capabilities and receipts", () => {
  it("producer status-only strict schema rejects internal payload injection", async () => {
    stubApi({
      "GET /api/v1/profiles/own/sections/products": {status:503,body:{status:503,code:"internal"}},
      "GET /api/v1/profiles/own/agar-cdp-statuses": {
        body: {
          profileId: PROFILE,
          items: [
            {
              id: RECORD,
              productLineIdentityId: PRODUCT,
              kind: "agar",
              status: "report_issued",
              comment: "Demo secret",
            },
          ],
          total: 1,
          offset: 0,
          limit: 25,
        },
      },
    });
    await expect(readOwnStatuses(PROFILE, 0)).rejects.toMatchObject({ status: 503 });
  });
  it("producer status response rejects foreign own profile", async () => {
    stubApi({
      "GET /api/v1/profiles/own/sections/products": {status:503,body:{status:503,code:"internal"}},
      "GET /api/v1/profiles/own/agar-cdp-statuses": {
        body: { profileId: uuid(99), items: [], total: 0, offset: 0, limit: 25 },
      },
    });
    await expect(readOwnStatuses(PROFILE, 0)).rejects.toMatchObject({ status: 404 });
  });
  it("producer own panel never requests private internal records", async () => {
    const fetch = stubApi({
      "GET /api/auth/me": { body: me("manufacturer") },
      "GET /api/v1/profiles/own/sections/products": {status:503,body:{status:503,code:"internal"}},
      "GET /api/v1/profiles/own/agar-cdp-statuses": {
        body: {
          profileId: PROFILE,
          items: [{ id: RECORD, productLineIdentityId: PRODUCT, kind: "cdp", status: "report_issued" }],
          total: 1,
          offset: 0,
          limit: 25,
        },
      },
    });
    renderRoute("/fixture", {
      locale: "en",
      routes: [{ path: "/fixture", element: <OwnAgarCdpStatuses profile={ownProfile({ profileId: PROFILE })} /> }],
    });
    expect(await screen.findByText(t.statuses.report_issued)).not.toBeNull();
    expect(screen.queryByText(t.progress)).toBeNull();
    expect(screen.queryByText(t.comment)).toBeNull();
    expect(fetch.mock.calls.some(([url]) => String(url).includes(BASE))).toBe(false);
  });
  it("preflight503 preserves editable dirty draft without sending write", async () => {
    let fail = false;
    const { user, fetch } = setup({
      overrides: {
        "GET /api/auth/me": () => (fail ? json({ status: 503, code: "internal" }, 503) : json(me("expert"))),
      },
    });
    await open(user);
    const field = screen.getByRole("textbox", { name: t.comment }) as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "Demo dirty preflight" } });
    fail = true;
    await user.click(screen.getByRole("button", { name: t.save }));
    await screen.findByRole("alert");
    expect(field.value).toBe("Demo dirty preflight");
    expect(field.disabled).toBe(false);
    expect(fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });
  it("native current policy denial at preflight hides fields without sending upload", async () => {
    let denied = false;
    const { user, fetch } = setup({
      overrides: { [`GET ${BASE}`]: () => (denied ? json(page([row()], false)) : json(page())) },
    });
    await open(user);
    denied = true;
    await user.upload(
      screen.getByLabelText(t.chooseReport),
      new File(["%PDF-1.7"], "Demo denied.pdf", { type: "application/pdf" }),
    );
    await screen.findByText(t.draftPreserved);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });
  it("revocation/recovery epoch ignores already pending late upload", async () => {
    let release!: (value: Response) => void,
      deny = false;
    const { user, queryClient } = setup({
      overrides: {
        [`POST ${BASE}/files`]: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
        "GET /api/auth/me": () => (deny ? json({ status: 503, code: "internal" }, 503) : json(me("expert"))),
      },
    });
    await open(user);
    await user.upload(
      screen.getByLabelText(t.chooseReport),
      new File(["%PDF-1.7"], "Demo pending.pdf", { type: "application/pdf" }),
    );
    await waitFor(() => expect(release).toBeTypeOf("function"));
    deny = true;
    await queryClient.invalidateQueries({ queryKey: meKey });
    await screen.findByText(t.draftPreserved);
    deny = false;
    await queryClient.invalidateQueries({ queryKey: meKey });
    await user.click(screen.getByRole("button", { name: t.retry }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: t.comment })).not.toBeNull());
    release(json({ upload: { ...file(1), canDownload: false } }, 201));
    await waitFor(() => expect(screen.queryByText(t.uploading)).toBeNull());
    expect(screen.queryByText(file(1).originalName!)).toBeNull();
  });
  it("actor A→B→A ignores upload started by the former mounted A", async () => {
    let release!: (value: Response) => void;
    const { user, queryClient } = setup({
      overrides: {
        [`POST ${BASE}/files`]: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      },
    });
    await open(user);
    await user.upload(
      screen.getByLabelText(t.chooseReport),
      new File(["%PDF-1.7"], "Demo prior-A.pdf", { type: "application/pdf" }),
    );
    await waitFor(() => expect(release).toBeTypeOf("function"));
    queryClient.setQueryData(meKey, { ...me("expert"), user: { ...me("expert").user, organizationId: uuid(998) } });
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    queryClient.setQueryData(meKey, me("expert"));
    await screen.findByText("Demo hidden manufacturer");
    release(json({ upload: { ...file(1), canDownload: false } }, 201));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(file(1).originalName!)).toBeNull();
  });
  it("fresh availability recovery overlays exact saved v1 only, not later v2", async () => {
    let read = 0;
    const f = file(1),
      { user } = setup({
        record: row({
          report: { ...f, contentAvailable: false, canDownload: false },
          reportFileId: f.fileId,
          reportFileVersionId: f.versionId,
          reportFileVersionNumber: 1,
        }),
        overrides: {
          [`GET ${BASE}/${RECORD}`]: () =>
            json(
              row({
                report: ++read === 1 ? { ...f, contentAvailable: false, canDownload: false } : f,
                reportFileId: f.fileId,
                reportFileVersionId: f.versionId,
                reportFileVersionNumber: 1,
              }),
            ),
        },
      });
    await open(user);
    await user.click(screen.getByRole("button", { name: t.reloadBaseline }));
    await waitFor(() => expect(screen.getAllByRole("link", { name: t.download }).length).toBeGreaterThan(0));
    expect(
      screen
        .getAllByRole("link", { name: t.download })
        .every((link) => link.getAttribute("href")?.endsWith("?version=1")),
    ).toBe(true);
    expect(screen.queryByText(file(2).originalName!)).toBeNull();
  });
  it("cannot silently convert create to existing CDP after race", async () => {
    let existing = false;
    const { user, fetch } = setup({
      record: null,
      overrides: {
        [`GET ${BASE}/product-options`]: (url) =>
          json({
            ...optionPage([product({ recordId: existing ? RECORD : null })]),
            limit: url.searchParams.has("ids") ? 100 : 25,
          }),
        [`GET ${BASE}/${RECORD}`]: {
          body: row({ kind: "cdp", source: "migration", recordedBy: null, recordedByName: null }),
        },
        [`POST ${BASE}`]: () => {
          existing = true;
          return json({ status: 409, code: "agar_cdp_record_exists" }, 409);
        },
      },
    });
    await user.click((await screen.findAllByRole("button", { name: t.createRecord }))[0]);
    await screen.findByRole("textbox", { name: t.comment });
    fireEvent.change(screen.getByRole("textbox", { name: t.comment }), { target: { value: "Demo new race intent" } });
    await user.click(screen.getByRole("button", { name: t.save }));
    await screen.findByText(t.conflictHint);
    expect(fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    await user.click(screen.getByRole("button", { name: t.reloadBaseline }));
    await screen.findByText(t.cdpRetained);
    expect((screen.getByRole("textbox", { name: t.comment }) as HTMLTextAreaElement).value).toBe(
      "Demo new race intent",
    );
  });
});
