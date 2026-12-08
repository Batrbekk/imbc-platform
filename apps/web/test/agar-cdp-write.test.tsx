import { act, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { meKey } from "@/lib/session";
import { leaveApp } from "@/lib/leave-app";
import { problem } from "./support/api";
import { BASE, RECORD, PRODUCT, URL, NEW_TIME, file, me, row, setup, uuid } from "./support/agar-cdp";
import en from "../messages/en.json";
vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn() }));
const t = en.agarCdp;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function open(user: ReturnType<typeof setup>["user"], fresh = false) {
  await user.click((await screen.findAllByRole("button", { name: fresh ? t.createRecord : t.openRecord }))[0]);
  return await screen.findByRole("region", { name: t.editor });
}
const comment = () => screen.getByRole("textbox", { name: t.comment }) as HTMLTextAreaElement;
const progress = () => screen.getByRole("textbox", { name: t.progress }) as HTMLInputElement;
async function status(user: ReturnType<typeof setup>["user"], value: keyof typeof t.statuses) {
  await user.click(screen.getByRole("combobox", { name: t.status }));
  await user.click(await screen.findByRole("option", { name: t.statuses[value] }));
}
const saved = (patch: Parameters<typeof row>[0] = {}) => row({ updatedAt: NEW_TIME, ...patch });
describe("AGAR / CDP writes", () => {
  it("new AGAR report-issued requires no report or derived percentage", async () => {
    const { user, fetch } = setup({
      record: null,
      overrides: {
        [`POST ${BASE}`]: (url, init) => {
          const body = JSON.parse(String(init?.body));
          return json(
            saved({ status: body.status, executionPercent: body.executionPercent, comment: body.comment }),
            201,
          );
        },
      },
    });
    await open(user, true);
    await status(user, "report_issued");
    await user.click(screen.getByRole("button", { name: t.save }));
    await screen.findByText(t.saveReceipt);
    const call = fetch.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      productLineIdentityId: PRODUCT,
      status: "report_issued",
      executionPercent: null,
      comment: null,
      reportFileId: null,
    });
  });
  it("existing CDP keeps immutable kind and explicit decimal CAS", async () => {
    const { user, fetch } = setup({
      record: row({ kind: "cdp", source: "migration", recordedBy: null, recordedByName: null }),
      overrides: {
        [`PUT ${BASE}/${RECORD}`]: {
          body: saved({
            kind: "cdp",
            source: "migration",
            recordedBy: null,
            recordedByName: null,
            executionPercent: "0.01",
          }),
        },
      },
    });
    await open(user);
    fireEvent.change(progress(), { target: { value: "0.01" } });
    await user.click(screen.getByRole("button", { name: t.save }));
    await screen.findByText(t.saveReceipt);
    const body = JSON.parse(String(fetch.mock.calls.find(([, init]) => init?.method === "PUT")?.[1]?.body));
    expect(body.executionPercent).toBe("0.01");
    expect(body.expectedUpdatedAt).toBe(row().updatedAt);
    expect(Object.keys(body).sort()).toEqual([
      "comment",
      "executionPercent",
      "expectedUpdatedAt",
      "reportFileId",
      "status",
    ]);
  });
  for (const count of [5001, 10000])
    it(`${count} emoji are Unicode code points, no browser UTF16 maxlength`, async () => {
      const { user, fetch } = setup({
        overrides: { [`PUT ${BASE}/${RECORD}`]: { body: saved({ comment: "😀".repeat(count) }) } },
      });
      await open(user);
      fireEvent.change(comment(), { target: { value: "😀".repeat(count) } });
      expect(comment().hasAttribute("maxlength")).toBe(false);
      await user.click(screen.getByRole("button", { name: t.save }));
      await screen.findByText(t.saveReceipt);
      expect(JSON.parse(String(fetch.mock.calls.find(([, init]) => init?.method === "PUT")?.[1]?.body)).comment).toBe(
        "😀".repeat(count),
      );
    });
  it.each(["100.01", "0.001", "-1", "101", "1e2", "12,5"])("invalid exact progress %s never writes", async (value) => {
    const { user, fetch } = setup();
    await open(user);
    fireEvent.change(progress(), { target: { value } });
    expect((screen.getByRole("button", { name: t.save }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });
  it("10001 emoji reject without write", async () => {
    const { user, fetch } = setup();
    await open(user);
    fireEvent.change(comment(), { target: { value: "😀".repeat(10001) } });
    expect((screen.getByRole("button", { name: t.save }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });
  it("requested cannot be invented without real manufacturer provenance", async () => {
    const { user } = setup();
    await open(user);
    await user.click(screen.getByRole("combobox", { name: t.status }));
    expect(screen.queryByRole("option", { name: t.statuses.requested })).toBeNull();
  });
  it("requested option exists for actual saved request", async () => {
    const { user } = setup({ record: row({ requestedByManufacturer: true, status: "requested" }) });
    await open(user);
    await user.click(screen.getByRole("combobox", { name: t.status }));
    expect(await screen.findByRole("option", { name: t.statuses.requested })).not.toBeNull();
  });
  it("unknown503 save retries byte-identical body and idempotency key", async () => {
    let n = 0;
    const { user, fetch } = setup({
      overrides: {
        [`PUT ${BASE}/${RECORD}`]: () =>
          ++n === 1
            ? json({ status: 503, code: "storage_unavailable" }, 503)
            : json(saved({ comment: "Demo retry intent" })),
      },
    });
    await open(user);
    fireEvent.change(comment(), { target: { value: "Demo retry intent" } });
    await user.click(screen.getByRole("button", { name: t.save }));
    await screen.findByText(t.uncertain);
    expect(comment().disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: t.retrySave }));
    await screen.findByText(t.saveReceipt);
    const calls = fetch.mock.calls.filter(([, init]) => init?.method === "PUT");
    expect(calls).toHaveLength(2);
    expect(calls[0][1]?.body).toBe(calls[1][1]?.body);
    expect(calls[0][1]?.headers).toEqual(calls[1][1]?.headers);
  });
  it("CAS409 requires explicit baseline reload and preserves dirty draft", async () => {
    let reads = 0,
      writes = 0;
    const { user, fetch } = setup({
      overrides: {
        [`GET ${BASE}/${RECORD}`]: () => json(++reads === 1 ? row() : saved({ comment: "Demo concurrent author" })),
        [`PUT ${BASE}/${RECORD}`]: () =>
          ++writes === 1
            ? json({ status: 409, code: "conflict" }, 409)
            : json(saved({ comment: "Demo retained intent" })),
      },
    });
    await open(user);
    fireEvent.change(comment(), { target: { value: "Demo retained intent" } });
    await user.click(screen.getByRole("button", { name: t.save }));
    await screen.findByText(t.conflictHint);
    await user.click(screen.getByRole("button", { name: t.reloadBaseline }));
    await waitFor(() => expect(comment().disabled).toBe(false));
    expect(comment().value).toBe("Demo retained intent");
    await user.click(screen.getByRole("button", { name: t.save }));
    await screen.findByText(t.saveReceipt);
    const calls = fetch.mock.calls.filter(([, init]) => init?.method === "PUT");
    expect(JSON.parse(String(calls[1][1]?.body)).expectedUpdatedAt).toBe(NEW_TIME);
    expect(calls[0][1]?.headers).not.toEqual(calls[1][1]?.headers);
  });
  it("saved unavailable report pin allows ordinary update unchanged", async () => {
    const f = { ...file(1), contentAvailable: false, canDownload: false };
    const { user, fetch } = setup({
      record: row({ report: f, reportFileId: f.fileId, reportFileVersionId: f.versionId, reportFileVersionNumber: 1 }),
      overrides: {
        [`PUT ${BASE}/${RECORD}`]: {
          body: saved({
            report: f,
            reportFileId: f.fileId,
            reportFileVersionId: f.versionId,
            reportFileVersionNumber: 1,
            comment: "Demo changed comment",
          }),
        },
      },
    });
    await open(user);
    expect(await screen.findByText(t.retainedMissing)).not.toBeNull();
    fireEvent.change(comment(), { target: { value: "Demo changed comment" } });
    await user.click(screen.getByRole("button", { name: t.save }));
    await screen.findByText(t.saveReceipt);
    expect(
      JSON.parse(String(fetch.mock.calls.find(([, init]) => init?.method === "PUT")?.[1]?.body)).reportFileId,
    ).toBe(f.fileId);
  });
  it("ClassC upload201 is optional candidate without download until save", async () => {
    const f = { ...file(1), fileId: uuid(933), canDownload: false };
    const { user, fetch } = setup({
      record: null,
      overrides: {
        [`POST ${BASE}/files`]: { status: 201, body: { upload: f } },
        [`POST ${BASE}`]: {
          status: 201,
          body: saved({
            report: { ...f, canDownload: true },
            reportFileId: f.fileId,
            reportFileVersionId: f.versionId,
            reportFileVersionNumber: 1,
          }),
        },
      },
    });
    await open(user, true);
    await user.upload(
      screen.getByLabelText(t.chooseReport),
      new File(["%PDF-1.7"], "Demo report.pdf", { type: "application/pdf" }),
    );
    await screen.findByText(f.originalName!);
    expect(screen.queryByRole("link", { name: t.download })).toBeNull();
    await user.click(screen.getByRole("button", { name: t.save }));
    await screen.findByText(t.saveReceipt);
    expect(
      screen.getAllByRole("link", { name: t.download }).every((a) => a.getAttribute("href")?.endsWith("?version=1")),
    ).toBe(true);
    const writes = fetch.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(2);
  });
  it("fresh role/org loss during upload ignores late private candidate", async () => {
    let release!: (response: Response) => void;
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
      new File(["%PDF-1.7"], "Demo late report.pdf", { type: "application/pdf" }),
    );
    await waitFor(() => expect(release).toBeTypeOf("function"));
    queryClient.setQueryData(meKey, { ...me("expert"), user: { ...me("expert").user, organizationId: uuid(991) } });
    release(json({ upload: { ...file(1), canDownload: false } }, 201));
    await waitFor(() => expect(screen.queryByText(file(1).originalName!)).toBeNull());
  });
  it("backgroundMe503 hides private fields, retained draft returns only after explicit scope recovery", async () => {
    let probe = false;
    const { user, queryClient } = setup({
      overrides: {
        "GET /api/auth/me": () => (probe ? json({ status: 503, code: "internal" }, 503) : json(me("expert"))),
      },
    });
    await open(user);
    fireEvent.change(comment(), { target: { value: "Demo dirty before outage" } });
    probe = true;
    await queryClient.invalidateQueries({ queryKey: meKey });
    await screen.findByText(t.draftPreserved);
    expect(screen.queryByRole("textbox")).toBeNull();
    probe = false;
    await queryClient.invalidateQueries({ queryKey: meKey });
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.click(screen.getByRole("button", { name: t.retry }));
    await waitFor(() => expect(comment().value).toBe("Demo dirty before outage"));
  });
  it("passively checks an open dirty editor, retries transient authority errors, and closes on terminal refusal", async () => {
    let status = 200;
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { user, fetch } = setup({
        overrides: { "GET /api/auth/me": () => status === 200 ? json(me("expert")) : json({ code: "forbidden" }, status) },
      });
      const passiveChecks = () => fetch.mock.calls.filter(([url, init]) =>
        String(url) === "/api/auth/me" && new Headers(init?.headers).get("x-imbc-passive-read") === "1");
      const contentReads = () => fetch.mock.calls.filter(([url]) => String(url).startsWith(BASE)).length;
      const advance = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms + 100); });
      await open(user);
      fireEvent.change(comment(), { target: { value: "Demo draft retained across authority checks" } });
      const initialChecks = passiveChecks().length;
      const initialContent = contentReads();
      await advance(60_000);
      expect(passiveChecks()).toHaveLength(initialChecks + 1);
      expect(contentReads()).toBe(initialContent);
      expect(comment().value).toBe("Demo draft retained across authority checks");

      status = 503;
      await advance(60_000);
      expect(screen.getByText(t.draftPreserved)).toBeTruthy();
      expect(screen.queryByRole("textbox")).toBeNull();
      status = 200;
      await advance(120_000);
      expect(passiveChecks()).toHaveLength(initialChecks + 3);
      expect(screen.queryByRole("textbox")).toBeNull();
      await user.click(screen.getByRole("button", { name: t.retry }));
      await waitFor(() => expect(comment().value).toBe("Demo draft retained across authority checks"));

      status = 403;
      await advance(60_000);
      expect(screen.getByText(t.accessLost)).toBeTruthy();
      expect(screen.queryByRole("region", { name: t.editor })).toBeNull();
      await advance(120_000);
      expect(passiveChecks()).toHaveLength(initialChecks + 4);
      expect(fetch.mock.calls.some(([, init]) => (init?.method ?? "GET") !== "GET")).toBe(false);
    } finally {
      visible.mockRestore();
      vi.useRealTimers();
    }
  });
  it("file HEAD403 hides full scope before any ordinary GET navigation", async () => {
    const f = file(1),
      { user } = setup({
        record: row({
          report: f,
          reportFileId: f.fileId,
          reportFileVersionId: f.versionId,
          reportFileVersionNumber: 1,
        }),
        overrides: { [`HEAD /api/v1/files/${f.fileId}/content?version=1`]: problem(403, "forbidden") },
      });
    await open(user);
    await user.click(screen.getByText(t.savedVersion));
    await user.click(screen.getAllByRole("link", { name: t.download })[0]);
    await waitFor(() => expect(screen.queryByText(f.originalName!)).toBeNull());
    expect(vi.mocked(leaveApp)).not.toHaveBeenCalled();
  });
  it("dirty route navigation uses existing leave guard", async () => {
    const { user, router } = setup();
    await open(user);
    fireEvent.change(comment(), { target: { value: "Demo dirty route" } });
    // The editor is modal; browser navigation must still go through the route guard.
    await act(() => router.navigate("/away"));
    expect(await screen.findByRole("alertdialog")).not.toBeNull();
    expect(router.state.location.pathname).toBe(URL);
  });
});
