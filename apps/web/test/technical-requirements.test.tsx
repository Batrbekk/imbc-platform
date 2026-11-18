import { focusManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { problem, stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const route = "/technical-requirements";
const api = `/api/v1${route}`;
const id = (suffix: number) => `00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const me: Me = {
  user: { id: id(1), organizationId: id(2), role: "manufacturer", organizationType: "manufacturer", fullName: null,
    email: "synthetic-manufacturer@technical.local", locale: "en" },
  gates: { mfa: true, responsibility: true },
  homePath: "/profile",
};
const scope = { expectedAccountId: me.user.id, expectedOrganizationId: me.user.organizationId };
const groups = [{ id: id(3), label: "Synthetic commodity group", products: [
  { id: id(4), label: "Synthetic valve", files: [{ id: id(5), kind: "str" }] },
  { id: id(6), label: "Synthetic empty product", files: [] },
] }];
const page = `${api}/${id(4)}/documents/${id(5)}/page`;
const fixture = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC"), (c) => c.charCodeAt(0));
const raster = () => new Response(fixture, { headers: {
  "content-type": "image/png", "content-length": String(fixture.byteLength), "x-imbc-page-count": "2",
} });

afterEach(() => focusManager.setFocused(undefined));

describe("manufacturer technical requirements", () => {
  it("opens only page images and clears a previous image while a page request is cancelled", async () => {
    const requests: unknown[] = [];
    let nextSignal: AbortSignal | undefined;
    let finish: (response: Response) => void = () => undefined;
    const late = new Promise<Response>((resolve) => { finish = resolve; });
    const fetch = stubApi({
      "GET /api/auth/me": { body: me },
      [`GET ${api}`]: (url) => {
        expect(Object.fromEntries(url.searchParams)).toEqual({ ...scope, locale: "en" });
        return Response.json({ groups, nextCursor: null });
      },
      [`POST ${page}`]: (_url, options) => {
        const body = JSON.parse(String(options?.body)) as { page: number };
        requests.push(body);
        expect(options?.cache).toBe("no-store");
        if (body.page === 2) { nextSignal = options?.signal ?? undefined; return late; }
        return raster();
      },
    });
    const { user } = renderRoute(route, { locale: "en" });
    await screen.findByText("Synthetic empty product");
    expect(screen.getByText(en.technicalRequirements.noDocuments)).toBeTruthy();
    expect(requests).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Open STR for Synthetic valve" }));
    const dialog = await screen.findByRole("dialog");
    const image = await within(dialog).findByRole("img", { name: "STR, page 1" });
    expect(image.getAttribute("src")).toMatch(/^data:image\/png;base64,/u);
    expect(within(dialog).queryByRole("link")).toBeNull();
    expect(dialog.querySelector("iframe, embed, object, [download]")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: en.technicalRequirements.zoomIn }));
    await within(dialog).findByRole("img", { name: "STR, page 1" });
    await user.click(within(dialog).getByRole("button", { name: en.technicalRequirements.next }));
    await waitFor(() => expect(nextSignal).toBeDefined());
    expect(within(dialog).queryByRole("img")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: en.technicalRequirements.close }));
    expect(nextSignal?.aborted).toBe(true);
    finish(raster());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(requests).toEqual([
      { ...scope, page: 1, zoom: "fit" }, { ...scope, page: 1, zoom: "large" }, { ...scope, page: 2, zoom: "large" },
    ]);
    expect(fetch.mock.calls.every(([request]) => !String(request).includes("/files/"))).toBe(true);
  });

  it("hides a just-opened old account's page before focus revalidation resolves", async () => {
    let changed = false;
    let finish!: (value: Response) => void;
    const currentSession = new Promise<Response>((resolve) => { finish = resolve; });
    const replacement: Me = { ...me, user: { ...me.user, id: id(101), organizationId: id(102) } };
    let rechecked = false;
    const scopes: Array<string | null> = [];
    stubApi({
      "GET /api/auth/me": () => {
        if (!changed) return Response.json(me);
        rechecked = true;
        return currentSession;
      },
      [`GET ${api}`]: (url) => {
        const expected = url.searchParams.get("expectedAccountId");
        scopes.push(expected);
        if (!changed) return Response.json({ groups, nextCursor: null });
        return Response.json({ code: "technical_requirements_account_changed" }, { status: expected === replacement.user.id ? 403 : 409 });
      },
      [`POST ${page}`]: () => changed ? Response.json({ code: "forbidden" }, { status: 403 }) : raster(),
    });
    const { user } = renderRoute(route, { locale: "en" });
    await user.click(await screen.findByRole("button", { name: "Open STR for Synthetic valve" }));
    await screen.findByRole("img", { name: "STR, page 1" });
    changed = true;
    await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
    await waitFor(() => expect(rechecked).toBe(true));
    expect(screen.queryByText("Synthetic valve")).toBeNull();
    expect(screen.queryByRole("img", { name: "STR, page 1" })).toBeNull();
    await act(async () => finish(Response.json(replacement)));
    await screen.findByText(en.technicalRequirements.catalogUnavailable);
    expect(scopes).toContain(replacement.user.id);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Synthetic valve")).toBeNull();
  });

  it("requires a current, explicitly ticked NDA and clears the old tick after a publication in Russian", async () => {
    let version = 7;
    let accepted = false;
    const decisions: unknown[] = [];
    const state = () => ({ accountId: me.user.id, organizationId: me.user.organizationId, accepted,
      profileLinked: accepted, acceptedAt: accepted ? "2026-11-18T00:00:00.000Z" : null,
      nda: { version, body: `Synthetic legal version ${version}.` } });
    stubApi({
      "GET /api/auth/me": { body: me },
      [`GET ${api}`]: () => accepted ? Response.json({ groups, nextCursor: null }) : Response.json({ code: "nda_acceptance_required" }, { status: 403 }),
      "GET /api/v1/nda/initial": () => Response.json(state()),
      "POST /api/v1/nda/initial": (_url, options) => {
        decisions.push(JSON.parse(String(options?.body)));
        if (version === 7) { version = 8; return Response.json({ code: "nda_version_changed" }, { status: 409 }); }
        accepted = true;
        return Response.json(state());
      },
    });
    const { user } = renderRoute(route, { locale: "ru" });
    const checkbox = () => screen.getByRole("checkbox", { name: ru.technicalRequirements.agreementTick });
    const accept = () => screen.getByRole<HTMLButtonElement>("button", { name: ru.technicalRequirements.agreementAccept });
    await screen.findByText("Synthetic legal version 7.");
    expect(accept().disabled).toBe(true);
    await user.click(checkbox());
    await user.click(accept());
    await screen.findByText("Synthetic legal version 8.");
    expect(checkbox().getAttribute("aria-checked")).toBe("false");
    expect(accept().disabled).toBe(true);
    await user.click(checkbox());
    await user.click(accept());
    await screen.findByText("Synthetic valve");
    expect(decisions).toEqual([7, 8].map((versionNumber) => ({ accountId: me.user.id,
      organizationId: me.user.organizationId, versionNumber, intent: "accept", accepted: true })));
  });

  it("shows a verification gate in Kazakh without requesting an image", async () => {
    const fetch = stubApi({ "GET /api/auth/me": { body: me }, [`GET ${api}`]: problem(403, "profile_verification_required") });
    renderRoute(route, { locale: "kk" });
    await screen.findByText(kk.technicalRequirements.verificationTitle);
    expect(screen.getByRole("link", { name: kk.technicalRequirements.openProfile }).getAttribute("href")).toBe("/profile");
    expect(fetch.mock.calls.some(([request]) => String(request).includes("/documents/"))).toBe(false);
  });
});
