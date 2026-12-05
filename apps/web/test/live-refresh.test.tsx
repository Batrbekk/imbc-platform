import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { focusManager } from "@tanstack/react-query";
import { useLiveRefresh } from "@/lib/live-refresh";
import { createQueryClient } from "@/lib/query-client";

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

it("P1-№13: an unfocused visible window does not poll page data, focus back does not read at once; a counter keeps polling", async () => {
  vi.useFakeTimers();
  let focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const page = vi.fn(async () => {});
  const counter = vi.fn(async () => {});
  const { unmount } = renderHook(() => {
    useLiveRefresh(true, 15_000, page);
    useLiveRefresh(true, 15_000, counter, { background: true });
  });
  await act(async () => {
    focused = false;
    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(45_000);
  });
  expect(page).not.toHaveBeenCalled();
  expect(counter).toHaveBeenCalledTimes(3);
  await act(async () => {
    focused = true;
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(page).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(page).toHaveBeenCalledTimes(1);
  unmount();
});

it("P1-№13: for TanStack Query intervals a visible window without focus is not focused", () => {
  createQueryClient();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  expect(focusManager.isFocused()).toBe(false);
  focus.mockReturnValue(true);
  expect(focusManager.isFocused()).toBe(true);
});
