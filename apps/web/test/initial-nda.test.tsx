import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { problem, stubApi } from "./support/api";
import { renderRoute } from "./support/render";

const session = (gates: Me["gates"] = { mfa: true, responsibility: true, initialNdaRequired: true }): Me => ({
  user: {
    id: "00000000-0000-4000-8000-000000000001",
    role: "manufacturer",
    email: "manufacturer@nda.local",
    organizationId: "00000000-0000-4000-8000-000000000002",
    organizationType: "manufacturer",
    fullName: null,
    locale: "en",
  },
  gates,
  homePath: "/manufacturer/overview",
});
const scope = { accountId: session().user.id, organizationId: session().user.organizationId };
const state = (version: number, body: string, accepted = false, profileLinked = accepted) => ({
  ...scope,
  nda: { version, body },
  accepted,
  profileLinked,
  acceptedAt: accepted ? "2026-11-18T00:00:00.000Z" : null,
});
const decision = (versionNumber: number) => ({ ...scope, versionNumber, intent: "accept", accepted: true });

const apiPath = "/api/v1/nda/initial";
const mePath = "/api/auth/me";
const acceptedSession = { mfa: true, responsibility: true };
const ndaUrl = (target: string) => `/auth/nda?returnTo=${encodeURIComponent(target)}`;

describe("FC-02: migrated manufacturer's first sign-in", () => {
  it("ADM-10: a staff member must accept a specifically flagged edition, without a manufacturer profile link",async()=>{
    let complete=false;const own=session({mfa:true,responsibility:true});own.user={...own.user,role:'observer',organizationType:'observer'};
    const values:unknown[]=[];const target='/account?tab=details';
    stubApi({
      [`GET ${mePath}`]:()=>Response.json({...own,gates:complete?own.gates:{...own.gates,initialNdaRequired:true,ndaRenewalRequired:true}}),
      [`GET ${apiPath}`]:{body:state(44,'Updated agreement for this account')},
      [`POST ${apiPath}`]:(_,init)=>{values.push(JSON.parse(String(init?.body)));complete=true;return Response.json(state(44,'Updated agreement for this account',true,false));},
    });
    const {user,router}=renderRoute(target,{locale:'en'});
    await screen.findByText('Updated agreement for this account');
    await user.click(screen.getByRole('checkbox'));await user.click(screen.getByRole('button',{name:en.initialNda.accept}));
    await waitFor(()=>expect(router.state.location.pathname).toBe('/account'));
    expect(values).toEqual([decision(44)]);
  });
  it("blocks the requested workspace while pending and restores the allowed query and fragment after an exact tick", async () => {
    let completed = false;
    const seen: unknown[] = [];
    const doc = "Synthetic NDA.\nSecond line, rendered as text: <a>test</a>";
    stubApi({
      [`GET ${mePath}`]: () => Response.json(completed ? session(acceptedSession) : session()),
      [`GET ${apiPath}`]: { body: state(7, doc) },
      [`POST ${apiPath}`]: (_url, init) => {
        seen.push(JSON.parse(String(init?.body)));
        completed = true;
        return Response.json(state(7, doc, true));
      },
    });
    const target = "/account?tab=details#documents";
    const { router, user } = renderRoute(target, { locale: "en" });
    await screen.findByRole("heading", { name: en.initialNda.title });
    expect(router.state.location).toMatchObject({
      pathname: "/auth/nda",
      search: `?returnTo=${encodeURIComponent(target)}`,
    });
    const legal = await screen.findByRole("document");
    expect(legal.textContent).toBe(doc);
    expect(legal.querySelector("a")).toBeNull();
    const button = screen.getByRole("button", { name: en.initialNda.accept });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    const checkbox = screen.getByRole("checkbox", { name: en.initialNda.checkbox });
    expect((checkbox as HTMLInputElement).checked).toBe(false);
    await user.click(checkbox);
    expect((button as HTMLButtonElement).disabled).toBe(false);
    await user.click(button);
    await waitFor(() =>
      expect(router.state.location).toMatchObject({ pathname: "/account", search: "?tab=details", hash: "#documents" }),
    );
    expect(seen).toEqual([decision(7)]);
  });

  it("after a publication conflict loads the changed text, clears the Kazakh tick and requires fresh consent", async () => {
    let version = 6;
    let completed = false;
    const seen: unknown[] = [];
    stubApi({
      [`GET ${mePath}`]: () => Response.json(completed ? session(acceptedSession) : session()),
      [`GET ${apiPath}`]: () => Response.json(state(version, `Synthetic major version ${version}.`)),
      [`POST ${apiPath}`]: (_url, init) => {
        seen.push(JSON.parse(String(init?.body)));
        if (version === 6) {
          version = 7;
          return Response.json({ code: "nda_version_changed" }, { status: 409 });
        }
        completed = true;
        return Response.json(state(7, "Synthetic major version 7.", true));
      },
    });
    const { router, user } = renderRoute(ndaUrl("/account"));
    const button = () => screen.getByRole("button", { name: kk.initialNda.accept });
    const checkbox = () => screen.getByRole("checkbox", { name: kk.initialNda.checkbox });
    await screen.findByText("Synthetic major version 6.");
    await user.click(checkbox());
    await user.click(button());
    await screen.findByText(kk.initialNda.changed);
    await screen.findByText("Synthetic major version 7.");
    expect((checkbox() as HTMLInputElement).checked).toBe(false);
    expect((button() as HTMLButtonElement).disabled).toBe(true);
    await user.click(checkbox());
    await user.click(button());
    await waitFor(() => expect(router.state.location.pathname).toBe("/account"));
    expect(seen).toEqual([decision(6), decision(7)]);
  });

  it.each(["/admin/accounts", "https://other.example/account", "/auth/nda"])(
    "does not read the agreement for an already accepted session and falls back from %s",
    async (target) => {
      const api = stubApi({ [`GET ${mePath}`]: { body: session(acceptedSession) } });
      const { router } = renderRoute(ndaUrl(target));
      await waitFor(() => expect(router.state.location.pathname).toBe("/manufacturer/overview"));
      expect(api.mock.calls.some(([path]) => path === apiPath)).toBe(false);
    },
  );

  it("keeps the Russian screen closed on failed read, supports retry and links existing consent without another checkbox", async () => {
    let available = false;
    let completed = false;
    const api = stubApi({
      [`GET ${mePath}`]: () => Response.json(completed ? session(acceptedSession) : session()),
      [`GET ${apiPath}`]: () =>
        available
          ? Response.json(state(7, "Synthetic NDA.", true, false))
          : Response.json({ code: "nda_unavailable" }, { status: 503 }),
      [`POST ${apiPath}`]: () => {
        completed = true;
        return Response.json(state(7, "Synthetic NDA.", true));
      },
    });
    const { router, user } = renderRoute(ndaUrl("/account"), { locale: "ru" });
    await screen.findByText(ru.initialNda.unavailable);
    expect(screen.queryByRole("checkbox")).toBeNull();
    available = true;
    await user.click(screen.getByRole("button", { name: ru.initialNda.retry }));
    await screen.findByText(ru.initialNda.alreadyAccepted);
    expect(screen.queryByRole("checkbox")).toBeNull();
    await user.click(screen.getByRole("button", { name: ru.initialNda.continue }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/account"));
    const body = api.mock.calls.find(([path, init]) => path === apiPath && init?.method === "POST")?.[1]?.body;
    expect(JSON.parse(String(body))).toEqual({ ...scope, versionNumber: 7, intent: "link_existing" });
  });

  it("refreshes the account after a rejected old-tab Continue and requires the new account's own tick", async () => {
    let switched = false;
    const accountId = "00000000-0000-4000-8000-000000000021";
    const organizationId = "00000000-0000-4000-8000-000000000022";
    const nextSession = { ...session(), user: { ...session().user, id: accountId, organizationId } };
    const api = stubApi({
      [`GET ${mePath}`]: () => Response.json(switched ? nextSession : session()),
      [`GET ${apiPath}`]: () =>
        Response.json(
          switched
            ? { ...state(7, "Agreement for the next account."), accountId, organizationId }
            : state(7, "The previous account already agreed.", true, false),
        ),
      [`POST ${apiPath}`]: () => {
        switched = true;
        return Response.json({ code: "nda_account_changed" }, { status: 409 });
      },
    });
    const { user } = renderRoute(ndaUrl("/account"), { locale: "en" });
    await user.click(await screen.findByRole("button", { name: en.initialNda.continue }));
    await screen.findByText("Agreement for the next account.");
    expect((screen.getByRole("checkbox", { name: en.initialNda.checkbox }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole("button", { name: en.initialNda.accept }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.mock.calls.filter(([path, init]) => path === apiPath && init?.method === "POST")).toHaveLength(1);
  });

  it("returns to the earlier session step if the BFF rejects cached auth and never submits without it", async () => {
    let needsResponsibility = false;
    const handlers = {
      [`GET ${mePath}`]: () =>
        Response.json(needsResponsibility ? session({ mfa: true, responsibility: false }) : session()),
      [`GET ${apiPath}`]: () => {
        needsResponsibility = true;
        return Response.json({ code: "responsibility_required" }, { status: 403 });
      },
      [`POST ${apiPath}`]: problem(403, "responsibility_required"),
    };
    const api = stubApi(handlers);
    const { router } = renderRoute(ndaUrl("/account"));
    await waitFor(() =>
      expect(router.state.location).toMatchObject({ pathname: "/auth/responsibility", search: "?returnTo=%2Faccount" }),
    );
    expect(api.mock.calls.some(([path, init]) => path === apiPath && init?.method === "POST")).toBe(false);
  });
});
