// P2-16 (wave 2 дизайнера 04.12.2026): пустое состояние «Доступ к API» — единый паттерн `ui.empty` прототипа:
// значок раздела, заголовок, описание и действие. Данные синтетические.
import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PortalKeyRegister } from "@/features/admin-pull-access/portal-key-register";

import en from "../messages/en.json";
import { renderRoute } from "./support/render";

const operator = { id: "00000000-0000-4000-8000-000000000021", name: "Synthetic Operator", type: "operator" as const };
const props = { operators: [operator], orgId: operator.id, rows: [], choose: vi.fn(), busy: false, error: false, retry: vi.fn(), ambiguous: false, blocked: false, onRevoke: vi.fn() };

describe("Доступ к API: пустые состояния (P2-16)", () => {
  it("нет ключей: значок ключа, заголовок, описание и «Выдать ключ», которое открывает выдачу", async () => {
    const onIssue = vi.fn();
    const { user } = renderRoute("/admin/system", { locale: "en", routes: [{ path: "/admin/system", element: <PortalKeyRegister {...props} mobile={false} onIssue={onIssue} /> }] });
    const list = (await screen.findByRole("heading", { name: en.adminSystem.keys })).closest("section")!;
    const empty = list.querySelector<HTMLElement>(".empty-state")!;
    expect(empty.querySelector("i.ph-key")).toBeTruthy();
    expect(within(empty).getByRole("heading", { level: 3 }).textContent).toBe(en.adminSystem.noKeys);
    expect(within(empty).getByText(en.adminSystem.firstKey)).toBeTruthy();
    await user.click(within(empty).getByRole("button", { name: en.adminSystem.issue }));
    expect(onIssue).toHaveBeenCalledTimes(1);
  });

  it("на телефоне — значок и заголовок без описания и действия (выдача ключа только на компьютере)", async () => {
    renderRoute("/admin/system", { locale: "en", routes: [{ path: "/admin/system", element: <PortalKeyRegister {...props} mobile onIssue={vi.fn()} /> }] });
    const empty = (await screen.findByText(en.adminSystem.noKeys)).closest<HTMLElement>(".empty-state")!;
    expect(empty.querySelector("i.ph-key")).toBeTruthy();
    expect(within(empty).queryByRole("button")).toBeNull();
  });

  it("нет организаций-операторов: значок организации, заголовок, описание и переход к организациям", async () => {
    renderRoute("/admin/system", { locale: "en", routes: [{ path: "/admin/system", element: <PortalKeyRegister {...props} operators={[]} orgId={null} rows={null} mobile={false} onIssue={vi.fn()} /> }] });
    const empty = (await screen.findByText(en.adminSystem.noOperators)).closest<HTMLElement>(".empty-state")!;
    expect(empty.querySelector("i.ph-buildings")).toBeTruthy();
    expect(within(empty).getByText(en.adminSystem.addOperatorHint)).toBeTruthy();
    expect(within(empty).getByRole("link", { name: en.adminSystem.organizations }).getAttribute("href")).toBe("/admin/accounts?tab=organizations");
  });
});
