import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useLiveRefresh } from "@/lib/live-refresh";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
it("suspends polling while hidden/offline, resumes once, never overlaps work and stops on unmount", async () => {
  vi.useFakeTimers();
  let visible: DocumentVisibilityState = "visible",
    online = true;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visible);
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  let finish: (() => void) | undefined;
  const refresh = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const { unmount } = renderHook(() => useLiveRefresh(true, 15_000, refresh));
  await act(async () => {
    visible = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(45_000);
  });
  expect(refresh).not.toHaveBeenCalled();
  await act(async () => {
    visible = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish!();
    online = false;
    window.dispatchEvent(new Event("offline"));
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => {
    online = true;
    window.dispatchEvent(new Event("online"));
    finish!();
  });
  expect(refresh).toHaveBeenCalledTimes(2);
  unmount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event("focus"));
  });
  expect(refresh).toHaveBeenCalledTimes(2);
});
