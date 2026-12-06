// Выпадающие фильтры очереди и каталога: список под кнопкой и не уже своих вариантов (OPR-02, REV-04).
import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import { stubApi } from "./support/api";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
});

function me(role: "expert" | "operator"): Me {
  return {
    user: {
      id: "00000000-0000-4000-8000-000000000001",
      email: `${role}@${role}.local`,
      fullName: null,
      role,
      organizationId: "00000000-0000-4000-8000-000000000002",
      organizationType: role === "operator" ? "operator" : "imbc",
      locale: "en",
    },
    gates: { mfa: true, responsibility: true },
    homePath: role === "expert" ? "/reviews" : "/dashboard",
    otpDelivery: "email",
  };
}

describe("выпадающие фильтры (OPR-02, REV-04)", () => {
  it("очередь SME: полный список статусов позволяет выбрать несколько значений", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("expert") },
      "GET /api/v1/reviews/queue": { body: { items: [], total: 0, offset: 0, limit: 25 } },
      "GET /api/v1/reviews/queue/experts": { body: [] },
    });
    const { user } = renderRoute("/reviews?archive=1", { locale: "en" });
    await user.click(await screen.findByText(en.reviews.statusFilter, { selector: "summary" }));
    expect(screen.getByRole("checkbox", { name: en.profile.statusValue.submitted })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: en.profile.statusValue.under_review })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: en.reviews.pendingChanges })).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: en.profile.statusValue.submitted }));
    await user.click(screen.getByRole("checkbox", { name: en.reviews.pendingChanges }));
    expect((screen.getByRole("checkbox", { name: en.profile.statusValue.submitted }) as HTMLInputElement).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByRole("checkbox", { name: en.reviews.pendingChanges }) as HTMLInputElement).getAttribute("aria-checked")).toBe("true");
  });

  // Каталог больше не использует Select shadcn: у списков дизайна (`Choice`, `FilterChoice`) нет `data-slot=select-content`,
  // их ширина и положение заданы CSS прототипа, который jsdom не считает. Закреплено то, что видно в разметке:
  // список — `role=listbox` в `#final-popover` и закрывается Escape (OPR-02).
  it("каталог: списки фильтров открываются в панели `#final-popover` и закрываются Escape", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/catalog/search": { body: { items: [], total: 0, page: 1, pageSize: 25 } },
    });
    const { user } = renderRoute("/catalog", { locale: "en" });

    for (const name of [en.portal.catalogue.survey, en.portal.catalogue.tierLabel, `Sort: ${en.portal.catalogue.sortRecommended}`]) {
      await user.click(await screen.findByRole("button", { name }));
      const list = await screen.findByRole("listbox");
      expect(list.closest("#final-popover"), name).toBeTruthy();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("listbox"), name).toBeNull());
    }
  });
});
