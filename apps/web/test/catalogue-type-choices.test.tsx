// Owner's remarks 03.12.2026, items 5 and 7 (screen-22): the commodity type filter of the catalogue offers the types the
// visible catalogue offers (prototype `unique(companies…products.type)`), only those of the chosen groups; choosing a group
// drops a type of another group. Retired dictionary values never come from the API (DATA-04). Synthetic data only.
import { waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Me } from "@/lib/session";

import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

const OPERATOR: Me = {
  user: {
    id: "00000000-0000-4000-8000-000000000031",
    email: "operator@operator.local",
    fullName: null,
    role: "operator",
    organizationId: "00000000-0000-4000-8000-000000000032",
    organizationType: "operator",
    locale: "en",
  },
  gates: { mfa: true, responsibility: true, initialNdaRequired: false },
  homePath: "/dashboard",
  otpDelivery: "email",
};
const entry = (n: number, code: string, name: string, parentCode: string) =>
  ({ id: `00000000-0000-4000-8000-0000000000${40 + n}`, code, name, parentCode });
const TYPES = [entry(1, "A-01", "Sample valves", "A"), entry(2, "A-02", "Sample cables", "A"), entry(3, "B-01", "Sample seals", "B")];

function start(entryUrl: string, offered: string[] | null) {
  const api = stubApi({
    "GET /api/auth/me": { body: OPERATOR },
    "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 20 } },
    "GET /api/v1/dictionaries/commodity_type/choices": { body: { items: TYPES, total: TYPES.length, page: 1, pageSize: 100 } },
    ...(offered ? { "GET /api/v1/catalog/commodity-types": { body: { codes: offered } } } : {}),
  });
  return { api, ...renderRoute(entryUrl, { locale: "en" }) };
}
async function typeChoices(user: ReturnType<typeof start>["user"]) {
  await waitFor(() => expect(document.querySelector('[data-fa=filter][data-fv="catalogue|type"]')).toBeTruthy());
  await user.click(document.querySelector<HTMLElement>('[data-fa=filter][data-fv="catalogue|type"]')!);
  const pop = document.querySelector("#final-popover > [data-final-pop]") as HTMLElement;
  await waitFor(() => expect(within(pop).queryAllByRole("checkbox").length).toBeGreaterThan(0));
  return within(pop).getAllByRole("checkbox").map((box) => box.closest("label")?.textContent ?? box.getAttribute("aria-label"));
}

describe("catalogue commodity type choices (items 5 and 7 of 03.12.2026)", () => {
  it("offers only types with a product in the visible catalogue, scoped to the chosen group", async () => {
    const { user, api } = start("/catalog?group=A", ["A-01", "B-01"]);
    await waitFor(() => expect(api.mock.calls.some(([url]) => String(url) === "/api/v1/catalog/commodity-types")).toBe(true));
    const labels = await typeChoices(user);
    expect(labels.some((label) => label?.includes("Sample valves"))).toBe(true);
    // A-02 has no product in the catalogue; B-01 belongs to another group.
    expect(labels.some((label) => label?.includes("Sample cables"))).toBe(false);
    expect(labels.some((label) => label?.includes("Sample seals"))).toBe(false);
  });

  it("falls back to the dictionary when the catalogue's list is unavailable", async () => {
    const { user } = start("/catalog", null);
    const labels = await typeChoices(user);
    expect(labels.filter((label) => /Sample (valves|cables|seals)/.test(label ?? ""))).toHaveLength(3);
  });

  it("choosing a group drops a chosen type of another group", async () => {
    const { user, router } = start("/catalog?type=B-01", ["A-01", "B-01"]);
    await typeChoices(user);
    await user.keyboard("{Escape}");
    await user.click(document.querySelector<HTMLElement>('[data-fa=filter][data-fv="catalogue|group"]')!);
    const pop = document.querySelector("#final-popover > [data-final-pop]") as HTMLElement;
    await user.click(within(pop).getByRole("checkbox", { name: "Group A", exact:true }));
    await waitFor(() => expect(new URLSearchParams(router.state.location.search).get("group")).toBe("A"));
    expect(new URLSearchParams(router.state.location.search).get("type")).toBeNull();
  });
});
