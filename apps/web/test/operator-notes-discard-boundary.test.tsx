import { type RouteObject } from "react-router";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OperatorNoteRead } from "@imbc/contracts";
import type { Me } from "@/lib/session";
import { routes } from "@/router";
import { renderRoute } from "./support/render";
import { stubApi } from "./support/api";
import en from "../messages/en.json";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const profile = id(1200), actor = id(1201), org = id(1202), manufacturer = id(1203);
const path = `/api/v1/profiles/${profile}/operator-notes`;
const url = `/companies/${profile}/operator-notes`;
const me: Me = {
  user: { id: actor, email: "author@notes.local", fullName: "Author", role: "operator",
    organizationId: org, organizationType: "operator", locale: "en" },
  gates: { mfa: true, responsibility: true }, homePath: "/dashboard",
};
const note: OperatorNoteRead = {
  id: id(1204), profileId: profile, manufacturerOrganizationId: manufacturer,
  operatorOrganizationId: org, operatorOrganizationName: "Operator", authorId: actor,
  authorName: "Author", body: "Private existing note", createdAt: "2026-11-16T04:05:06.000000Z",
  updatedAt: "2026-11-16T04:05:06.000000Z", deletedAt: null,
};
afterEach(() => vi.restoreAllMocks());

describe("Notes explicit discard before the destination React tree commits", () => {
  it.each(["POST", "DELETE"] as const)("fences an unsent %s when accepted navigation retains the old tree", async method => {
    let held = false, releaseMe!: (response: Response) => void;
    let ready = false, releasePage!: () => void;
    const page = new Promise<void>(resolve => { releasePage = () => { ready = true; resolve(); }; });
    function WaitingCatalog() {
      if (!ready) throw page;
      return <p>Destination has committed</p>;
    }
    function destination(route: RouteObject): RouteObject {
      if (route.path === "catalog") return { ...route, lazy: undefined, Component: WaitingCatalog };
      return { ...route, children: route.children?.map(destination) } as RouteObject;
    }
    const mock = stubApi({
      "GET /api/auth/me": () => held ? new Promise(resolve => { releaseMe = resolve; }) : Response.json(me),
      [`GET ${path}`]: { body: { profileId: profile, manufacturerOrganizationId: manufacturer,
        operatorOrganizationId: org, canWrite: true, items: [note], total: 1, offset: 0, limit: 25 } },
      [`POST ${path}`]: () => Response.json(note, { status: 201 }),
      [`DELETE ${path}/${note.id}`]: () => Response.json({ ...note, deletedAt: "2026-11-16T04:05:07.000000Z", updatedAt: "2026-11-16T04:05:07.000000Z" }),
    });
    const { user, router } = renderRoute(url, { locale: "en", routes: routes.map(destination) });
    try {
      await screen.findByText(note.body);
      await user.click(screen.getByRole("button", { name: method === "POST" ? en.operatorNotes.createTitle : en.operatorNotes.delete }));
      const dialog = within(await screen.findByRole("dialog"));
      if (method === "POST") await user.type(dialog.getByRole("textbox"), "Discarded private intent");
      held = true;
      await user.click(dialog.getByRole("button", { name: method === "POST" ? en.operatorNotes.save : en.operatorNotes.delete }));
      await waitFor(() => expect(releaseMe).toBeTypeOf("function"));
      await act(() => router.navigate("/catalog"));
      await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: en.profileEditor.discard }));
      await waitFor(() => expect(router.state.location.pathname).toBe("/catalog"));
      // The router has accepted the user's discard while React retains the old subtree.
      expect(screen.queryByText("Destination has committed")).toBeNull();
      held = false;
      await act(async () => { releaseMe(Response.json(me)); });
      expect(mock.mock.calls.filter(([, init]) => init?.method === method)).toHaveLength(0);
    } finally {
      await act(async () => releasePage());
    }
  });
});
