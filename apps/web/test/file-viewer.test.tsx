// SYS-04: общий просмотрщик вложений и страниц документа (A-04, A-30, A-32, A-39).
import { focusManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ownProductionSchema, profileFileSchema } from "@imbc/contracts";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { stubApi } from "./support/api";
import { mainSection, MANUFACTURER, overview, ownProfile, uuid } from "./support/profile-fixtures";
import { renderRoute } from "./support/render";

const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC"), (c) =>
  c.charCodeAt(0));
const raster = (pages = 3) =>
  new Response(png.slice(), { headers: { "content-type": "image/png", "content-length": String(png.byteLength), "x-imbc-page-count": String(pages) } });
const busy = () => Response.json({ code: "technical_requirements_viewer_busy" }, { status: 503 });

afterEach(() => focusManager.setFocused(undefined));

describe("A-04: saved attachment in a thread", () => {
  const when = "2026-11-29T12:00:00.000Z";
  const me: Me = {
    user: { id: uuid(1), organizationId: uuid(2), role: "operator", organizationType: "operator", email: "operator@fixture.local", fullName: "Test operator", locale: "en" },
    gates: { mfa: true, responsibility: true },
    homePath: "/operator",
  };
  const row = { id: uuid(3), displayId: "INQ-001", subject: "Valve specifications", direction: "outgoing", counterparty: "manufacturer",
    counterpartyName: "Fixture plant", authorName: "Test operator", authorRole: "operator", profile: { id: uuid(4), organizationName: "Fixture plant" },
    sectionKind: null, status: "open", anonymous: true, isRead: true, createdAt: when, updatedAt: when, version: 3, attachmentCount: 1 };
  const base = "/api/v1/inquiries";
  it("opens a PNG as a data: image in the shared viewer (no blob:, no iframe) and retries a temporary 503", async () => {
    let failures = 1;
    const reads: string[] = [];
    stubApi({
      "GET /api/auth/me": { body: me },
      ["GET " + base]: { body: { items: [row], total: 1, offset: 0, limit: 10, tabs: { all: 1, incoming: 0, outgoing: 1 }, kpis: { all: 1, waiting: 1, replied: 0, private: 0 }, unreadCount: 0, unreadRepliedCount: 0, authors: [], asOf: when } },
      ["GET " + base + "/" + row.id]: { body: { thread: row, canReply: true, messages: [{ id: uuid(5), senderRole: "manufacturer", authorName: "Plant", body: "Photo", sentAt: when,
        attachments: [{ id: uuid(8), name: "qa-photo.png", mimeType: "image/png", sizeBytes: png.byteLength }] }] } },
      ["GET " + base + "/" + row.id + "/attachments/" + uuid(8)]: (url) => {
        reads.push(url.pathname);
        // 503 three times: the first open and both automatic retries fail, «Try again» reads the same file.
        if (failures > 0 && reads.length <= 3) return Response.json({ code: "storage_unavailable" }, { status: 503 });
        failures = 0;
        return new Response(png.slice(), { headers: { "content-type": "image/png" } });
      },
    });
    const { user } = renderRoute("/operator/requests", { locale: "en" });
    await user.click(await screen.findByText(row.displayId, {}, { timeout: 5000 }));
    await user.click((await screen.findAllByRole("button", { name: /qa-photo\.png/u }, { timeout: 5000 })).find((b) => b.hasAttribute("data-file-preview"))!);
    const viewer = await screen.findByRole("dialog", { name: "qa-photo.png" });
    const alert = await within(viewer).findByRole("alert", {}, { timeout: 6000 });
    expect(alert.textContent).toContain(en.portal.viewer.busy.replace("{code}", "503"));
    await user.click(within(alert).getByRole("button", { name: en.portal.viewer.retry }));
    const image = await within(viewer).findByRole("img", { name: "qa-photo.png" });
    expect(image.getAttribute("src")).toMatch(/^data:image\/png;base64,/u);
    expect(viewer.querySelector("iframe, embed, object, [src^='blob:']")).toBeNull();
    expect(new Set(reads)).toEqual(new Set([base + "/" + row.id + "/attachments/" + uuid(8)]));
    expect(within(viewer).getByRole("button", { name: en.portal.viewer.download })).toBeTruthy();
  }, 15000);
});

describe("A-32, A-39: protected document pages", () => {
  const me: Me = {
    user: { id: uuid(1), organizationId: uuid(2), role: "manufacturer", organizationType: "manufacturer", fullName: null, email: "m@technical.local", locale: "ru" },
    gates: { mfa: true, responsibility: true },
    homePath: "/profile",
  };
  const api = "/api/v1/technical-requirements";
  const groups = [{ id: uuid(3), label: "Группа D", products: [{ id: uuid(4), label: "Synthetic valve", files: [{ id: uuid(5), kind: "ktre" }] }] }];
  it("keeps the drawn page, shows the 503 reason with «Повторить» in the same viewer and restores it without a reload", async () => {
    let mode: "ok" | "busy" = "ok";
    const bodies: unknown[] = [];
    stubApi({
      "GET /api/auth/me": { body: me },
      ["GET " + api]: { body: { groups, nextCursor: null } },
      [`POST ${api}/${uuid(4)}/documents/${uuid(5)}/page`]: (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return mode === "busy" ? busy() : raster();
      },
    });
    const { user } = renderRoute("/technical-requirements", { locale: "ru" });
    await user.click(await screen.findByRole("button", { name: /KTRE/u }, { timeout: 5000 }));
    const viewer = await screen.findByRole("dialog");
    const page = await within(viewer).findByRole("img", { name: /KTRE/u });
    // The page bar lives inside the viewer, outside the scrolling sheet, with both arrows (A-39).
    const bar = viewer.querySelector("[data-viewer-pages]")!;
    expect(bar.closest(".viewer-sheet")).toBeNull();
    expect(bar.textContent).toContain("Страница 1 из 3");
    expect(within(bar as HTMLElement).getByRole("button", { name: ru.portal.viewer.next })).toBeTruthy();
    mode = "busy";
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    const alert = await within(viewer).findByRole("alert", {}, { timeout: 6000 });
    expect(alert.textContent).toContain(ru.portal.viewer.busy.replace("{code}", "503"));
    expect(page.isConnected).toBe(true);
    expect(within(viewer).getByRole("button", { name: ru.portal.viewer.zoomIn })).toHaveProperty("disabled", false);
    mode = "ok";
    await user.click(within(alert).getByRole("button", { name: ru.portal.viewer.retry }));
    await waitFor(() => expect(within(viewer).queryByRole("alert")).toBeNull());
    expect(within(viewer).getByRole("img", { name: /KTRE/u })).toBeTruthy();
    expect(new Set(bodies.map((body) => JSON.stringify(body)))).toEqual(
      new Set([JSON.stringify({ expectedAccountId: uuid(1), expectedOrganizationId: uuid(2), page: 1, zoom: "fit" })]),
    );
    expect(viewer.querySelector("a[href], [download], iframe")).toBeNull();
  }, 15000);
});

describe("A-30: production photo thumbnails", () => {
  it("reads thumbnails from the preview route one at a time and shows each file name once", async () => {
    const photo = (n: number, name: string) =>
      profileFileSchema.parse({ fileId: uuid(700 + n), versionId: uuid(800 + n), versionNumber: 2, originalName: name, byteSize: png.byteLength,
        mediaType: "image/png", contentAvailable: true, uploadedAt: "2026-11-16T06:00:00.000Z", canDownload: true });
    const photos = [photo(1, "workshop-north-entrance-soocg.png"), photo(2, "Цех.png")];
    const production = ownProductionSchema.parse({ ...mainSection(), kind: "production", completeness: { percent: 100, missing: [] }, data: {
      editable: { areaSqm: null, workshopCount: null, utilisationPercent: null, processEntryIds: [], photoIds: photos.map((p) => p.fileId), equipment: [] },
      photos, equipmentPhotos: [], selectedReferences: { processes: [], equipmentTypes: [] }, productChoices: [] } });
    let active = 0,
      peak = 0;
    const reads: string[] = [];
    const preview = async (url: URL) => {
      reads.push(url.pathname + url.search);
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active--;
      return new Response(png.slice(), { headers: { "content-type": "image/png" } });
    };
    stubApi({
      "GET /api/auth/me": { body: MANUFACTURER },
      "GET /api/v1/profiles/own": { body: ownProfile({ status: production.profileStatus }) },
      "GET /api/v1/profiles/own/sections": { body: overview() },
      "GET /api/v1/profiles/own/sections/production": { body: production },
      "GET /api/v1/profiles/own/sections/production/choices": { body: [] },
      [`GET /api/v1/files/${uuid(701)}/preview`]: preview,
      [`GET /api/v1/files/${uuid(702)}/preview`]: preview,
    });
    renderRoute("/profile/production", { locale: "en" });
    await waitFor(() => expect(document.querySelectorAll("img[data-gallery-thumbnail='ready']")).toHaveLength(2), { timeout: 8000 });
    expect(reads.sort()).toEqual([`/api/v1/files/${uuid(701)}/preview?version=2`, `/api/v1/files/${uuid(702)}/preview?version=2`]);
    expect(peak).toBe(1);
    for (const image of document.querySelectorAll<HTMLImageElement>("img[data-gallery-thumbnail='ready']"))
      expect(image.src).toMatch(/^data:image\/png;base64,/u);
    const tile = screen.getByRole("button", { name: en.profileProduction.openPhoto.replace("{name}", "workshop-north-entrance-soocg.png") });
    expect(tile.querySelector(".file-name")?.getAttribute("title")).toBe("workshop-north-entrance-soocg.png");
    expect(tile.closest("li")?.querySelector(".mfr-file-name")).toBeNull();
    expect(screen.getAllByText("workshop-north-entrance-soocg", { exact: false })).toHaveLength(1);
  }, 15000);
});

describe("B-13: PDFs by commodity", () => {
  it("lists commodities with a PDF first, filters by name and by «With PDF only»", async () => {
    const me: Me = {
      user: { id: uuid(1), organizationId: uuid(2), role: "manufacturer", organizationType: "manufacturer", fullName: null, email: "m@forecast.local", locale: "en" },
      gates: { mfa: true, responsibility: true },
      homePath: "/profile",
    };
    const edition = { id: uuid(3), horizonEndYear: 2031, publishedAt: "2026-11-25T09:00:00Z" };
    const item = { id: uuid(4), description: "Synthetic pump", tnVedCode: "0012345678", kpvedCode: "20.15", kpvedName: "Pumps", totalQuantity: "10",
      commodity: { id: uuid(5), name: "Pumps" }, subcommodity: { id: uuid(6), name: "Sub" }, unit: { id: uuid(7), name: "pcs" },
      hasApprovedManufacturerClassification: true, groups: [], sourceGroup: null };
    const items = [
      { commodityId: uuid(10), label: "Bearings", available: false },
      { commodityId: uuid(11), label: "Cables", available: false },
      { commodityId: uuid(12), label: "Electric Motors / Drives", available: true },
    ];
    stubApi({
      "GET /api/auth/me": { body: { ...me, portalForecastDocuments: true } },
      "GET /api/v1/forecast": { body: { edition, items: [item], total: 1, offset: 0, limit: 10 } },
      "GET /api/v1/forecast/commodity-documents": { body: { versionId: edition.id, releaseId: uuid(87), items } },
    });
    const { user } = renderRoute("/manufacturer/forecast", { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.portalForecastEditions.byCommodity }, { timeout: 5000 }));
    const panel = await screen.findByRole("dialog", { name: en.portalForecastEditions.byCommodity });
    await user.click(within(panel).getByRole("button", { name: en.portalForecastEditions.sourcePdfs }));
    const lines = () => [...panel.querySelectorAll(".pub-pdf-directory .pub-pdf-line strong")].map((n) => n.textContent);
    await waitFor(() => expect(lines()).toEqual(["Electric Motors / Drives", "Bearings", "Cables"]));
    expect(within(panel).getByText("1 commodity with a PDF of 3")).toBeTruthy();
    await user.click(within(panel).getByRole("checkbox", { name: en.portalForecastEditions.onlyWithPdf }));
    expect(lines()).toEqual(["Electric Motors / Drives"]);
    await user.click(within(panel).getByRole("checkbox", { name: en.portalForecastEditions.onlyWithPdf }));
    await user.type(within(panel).getByRole("searchbox", { name: en.portalForecastEditions.searchCommodity }), "cab");
    expect(lines()).toEqual(["Cables"]);
    await user.type(within(panel).getByRole("searchbox", { name: en.portalForecastEditions.searchCommodity }), "zzz");
    expect(within(panel).getByRole("status").textContent).toBe(en.portalForecastEditions.noCommodityMatch);
  }, 15000);
});
