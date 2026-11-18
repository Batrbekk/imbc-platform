import { StrictMode } from "react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Providers } from "@/components/app/providers";
import { AppShell } from "@/components/app/app-shell";
import { createQueryClient } from "@/lib/query-client";
import { meKey, type Me } from "@/lib/session";
import { LpsPage } from "@/routes/app/lps";
import { LpsCompaniesPage } from "@/routes/app/lps-companies";
import en from "../messages/en.json";
import { lpsList, lpsMe, LPS_ENTRY, LPS_COMPANY, stubLps } from "./support/lps";

const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const shapes = [
  { path: "/lps", api: "entries", marker: LPS_ENTRY.scopeDescription,
    body: (name: string) => lpsList([{ ...LPS_ENTRY, scopeDescription: name }]) },
  { path: "/lps/companies", api: "companies", marker: LPS_COMPANY.name,
    body: (name: string) => ({ total: 1, limit: 50, offset: 0, items: [{ ...LPS_COMPANY, name }] }) },
];
const routers: ReturnType<typeof createMemoryRouter>[] = [];
afterEach(() => { for (const router of routers) router.dispose(); routers.length = 0; });
function mount(path: string) {
  const client = createQueryClient(); client.setDefaultOptions({ queries: { retry: false } });
  const router = createMemoryRouter([
    { Component: AppShell, children: [
      { path: "/lps", Component: LpsPage, handle: { title: "lps.title", preserveTransientSession: true } },
      { path: "/lps/companies", Component: LpsCompaniesPage, handle: { title: "lps.companies", preserveTransientSession: true } },
    ] },
    { path: "/outside", element: <p>Outside the retired LPS visit</p> },
  ], { initialEntries: [path] });
  routers.push(router); window.history.replaceState(null, "", path); document.documentElement.lang = "en";
  render(<StrictMode><Providers initialLocale="en" initialMessages={en} queryClient={client}><RouterProvider router={router} /></Providers></StrictMode>);
  return { client, router, user: userEvent.setup() };
}
describe("LPS StrictMode keeps actual authority boundaries while cancelling old visits", () => {
  it.each(shapes)("$path old visit's late server refusal cannot latch a fresh visit of the same actor", async shape => {
    let delayed = true;
    const releases: ((value: Response) => void)[] = [];
    stubLps("director", { [`GET /api/v1/lps/${shape.api}`]: () => delayed ?
      new Promise<Response>(resolve => { releases.push(resolve); }) : response(shape.body("Current new visit")) });
    const { router } = mount(shape.path);
    await waitFor(() => expect(releases.length).toBeGreaterThan(0));
    await act(() => router.navigate("/outside")); await screen.findByText("Outside the retired LPS visit");
    delayed = false; await act(() => router.navigate(shape.path)); await screen.findAllByText("Current new visit");
    await act(async () => { for (const release of releases) release(response({ code: "forbidden" }, 403)); });
    expect(screen.queryByText(shape.marker)).toBeNull(); await screen.findByRole("table");
    await screen.findAllByText("Current new visit");
  });
  it.each(shapes)("$path synchronous observed A-B-A retires old reads even after StrictMode reattachment", async shape => {
    let delayed = true;
    const releases: ((value: Response) => void)[] = [];
    stubLps("director", { [`GET /api/v1/lps/${shape.api}`]: () => delayed ?
      new Promise<Response>(resolve => { releases.push(resolve); }) : response(shape.body("Explicitly proved current record")) });
    const { client, user } = mount(shape.path);
    await waitFor(() => expect(releases.length).toBeGreaterThan(0));
    const a = client.getQueryData<Me>(meKey)!;
    await act(() => {
      client.setQueryData(meKey, { ...a, user: { ...a.user, organizationId: "00000000-0000-4000-8000-000000005555" } });
      client.setQueryData(meKey, a);
    });
    delayed = false;
    await act(async () => { for (const release of releases) release(response(shape.body("Old cancelled visit result"))); });
    expect(screen.queryByText("Old cancelled visit result")).toBeNull(); expect(screen.queryByRole("table")).toBeNull();
    await user.click(await screen.findByRole("button", { name: en.lps.retry }));
    await screen.findAllByText("Explicitly proved current record"); await screen.findByRole("table");
    expect(client.getQueryData<Me>(meKey)?.user.organizationId).toBe(lpsMe("director").user.organizationId);
  });
});
