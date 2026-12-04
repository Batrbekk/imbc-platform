import { describe, expect, it } from "vitest";

import { isRefreshing, keepPreviousWithin } from "@/lib/keep-previous";
import { createQueryClient } from "@/lib/query-client";

// Owner's remarks 03.12.2026: the shared loading rule of the portal.
describe("keepPreviousWithin", () => {
  it("keeps the previous result of the same owner and never of another account or proof", () => {
    const keep = keepPreviousWithin(["catalog", "user-a", 3]);
    expect(keep({ rows: 1 }, { queryKey: ["catalog", "user-a", 3, "?page=2"] })).toEqual({ rows: 1 });
    expect(keep({ rows: 1 }, { queryKey: ["catalog", "user-b", 3, "?page=2"] })).toBeUndefined();
    expect(keep({ rows: 1 }, { queryKey: ["catalog", "user-a", 4, "?page=2"] })).toBeUndefined();
    expect(keep({ rows: 1 }, undefined)).toBeUndefined();
  });

  it("marks a background refresh, not a first load", () => {
    expect(isRefreshing({ isPlaceholderData: true, isFetching: true, isPending: false })).toBe(true);
    expect(isRefreshing({ isPlaceholderData: false, isFetching: true, isPending: false })).toBe(true);
    expect(isRefreshing({ isPlaceholderData: false, isFetching: true, isPending: true })).toBe(false);
    expect(isRefreshing({ isPlaceholderData: false, isFetching: false, isPending: false })).toBe(false);
  });

  it("the client keeps shown pages for five minutes and treats them as fresh for 30 seconds", () => {
    const queries = createQueryClient().getDefaultOptions().queries!;
    expect(queries.staleTime).toBe(30_000);
    expect(queries.gcTime).toBe(300_000);
  });
});
