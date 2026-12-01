import { act, render } from "@testing-library/react";
import { useEffect } from "react";
import { createMemoryRouter, RouterProvider, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ACTIVITY_PING_INTERVAL_MS, useActivityKeepAlive } from "@/lib/activity";

const nav = new Map<string, (to: string) => void>();
function Probe() {
  useActivityKeepAlive();
  const navigate = useNavigate();
  useEffect(() => {
    nav.set("go", (to) => void navigate(to));
  }, [navigate]);
  return null;
}

describe("AUTH-05: real activity extends the session, background reads do not", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-01T10:00:00Z") });
    fetchMock = vi.fn(async () => new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const pings = () =>
    fetchMock.mock.calls.filter(([url, init]) => url === "/api/auth/me" && !(init as RequestInit).headers?.["x-imbc-passive-read" as never]);

  it("clicks, keys and navigation send one non-passive session request per minute", async () => {
    const router = createMemoryRouter([{ path: "*", element: <Probe /> }], { initialEntries: ["/dashboard"] });
    render(<RouterProvider router={router} />);
    expect(pings()).toHaveLength(0); // the first minute after load is already covered by the load itself

    act(() => { window.dispatchEvent(new Event("pointerdown")); });
    expect(pings()).toHaveLength(0);

    act(() => { vi.advanceTimersByTime(ACTIVITY_PING_INTERVAL_MS); });
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" })); });
    expect(pings()).toHaveLength(1);
    const headers = (pings()[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers["x-imbc-passive-read"]).toBeUndefined();

    act(() => { window.dispatchEvent(new Event("pointerdown")); });
    expect(pings()).toHaveLength(1);

    act(() => { vi.advanceTimersByTime(ACTIVITY_PING_INTERVAL_MS); });
    await act(async () => { nav.get("go")!("/catalog"); });
    expect(pings()).toHaveLength(2);
  });

  it("idle time alone sends nothing", () => {
    const router = createMemoryRouter([{ path: "*", element: <Probe /> }], { initialEntries: ["/dashboard"] });
    render(<RouterProvider router={router} />);
    act(() => { vi.advanceTimersByTime(31 * 60_000); });
    expect(pings()).toHaveLength(0);
  });
});
