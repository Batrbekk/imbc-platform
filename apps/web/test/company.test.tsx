// Страница компании из каталога, только для чтения (OPR-09, OPR-10, OPR-11, GEN-13).
import type { CompanyPage } from "@imbc/contracts";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Me } from "@/lib/session";

import en from "../messages/en.json";
import kk from "../messages/kk.json";
import ru from "../messages/ru.json";
import { problem, stubApi } from "./support/api";
import { renderRoute } from "./support/render";

vi.mock("@/lib/leave-app", () => ({ leaveApp: vi.fn(), reloadApp: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
});

const ID = "00000000-0000-4000-8000-000000000010";
const URL_PATH = `/api/v1/catalog/companies/${ID}`;

function me(role: "operator" | "observer"): Me {
  return {
    user: {
      id: "00000000-0000-4000-8000-000000000001",
      email: `${role}@${role}.local`,
      fullName: null,
      role,
      organizationId: "00000000-0000-4000-8000-000000000002",
      organizationType: role,
      locale: "kk",
    },
    gates: { mfa: true, responsibility: true },
    homePath: "/dashboard",
    otpDelivery: "email",
  };
}

const FOCAL_POINT = {
  fullName: "Айгерим Сапарова",
  position: "Коммерческий директор",
  email: "focal@company1.demo.local",
  phone: "+7 701 000 00 01",
};

/** Ответ наблюдателю: ключа focalPoint нет (GEN-13). */
const OBSERVER_PAGE: CompanyPage = {
  profileId: ID,
  bin: "240100000001",
  nameEn: "Demo Metal Structures LLP",
  nameRu: "ТОО «Демо Металл Конструкция»",
  region: "KZ-ATY",
  commodityGroups: ["A", "C"],
  tnvedCodes: ["7308100000", "7308909809"],
  mainTnved: "7308909809",
  headcountTotal: 1240,
  certificates: [
    { type: "ISO 9001", validUntil: "2027-11-12" },
    { type: "API 6D", validUntil: null },
  ],
  siteSurveyed: true,
  tier: "tier_2",
  unifiedRegister: true,
  worksWithCount: 2,
  updateStatus: "active",
  pendingChanges: false,
  verifiedAt: "2026-11-11T20:00:00Z",
  companyPhone: "+7 700 000 00 01",
  companyEmail: "info@company1.demo.local",
};
const OPERATOR_PAGE: CompanyPage = { ...OBSERVER_PAGE, focalPoint: FOCAL_POINT };

function stubCompany(role: "operator" | "observer", body: CompanyPage | ReturnType<typeof problem>) {
  return stubApi({
    "GET /api/auth/me": { body: me(role) },
    [`GET ${URL_PATH}`]: typeof body === "function" ? body : { body },
  });
}

/** Значение строки «подпись — значение» в карточках раздела «Сведения» (шапка профиля подписи «БИН» тоже содержит). */
const field = (label: string) =>
  within(document.getElementById("sec-about") as HTMLElement).getByText(label, { selector: ".kv-label" }).nextElementSibling
    ?.textContent;
const section = (tab: string) => document.getElementById(`sec-${tab}`) as HTMLElement;

describe("страница компании (OPR-09, OPR-10)", () => {
  it("оператор видит реквизиты, сертификаты, тир, статус и focal point", async () => {
    stubCompany("operator", OPERATOR_PAGE);
    renderRoute(`/companies/${ID}`, { locale: "ru" });

    expect(await screen.findByRole("heading", { level: 1, name: OPERATOR_PAGE.nameRu })).toBeTruthy();
    expect(screen.getByText(OPERATOR_PAGE.nameEn)).toBeTruthy();
    // Тир и актуальность — плашки шапки профиля (OPR-06, OPR-09); тексты — как в каталоге.
    const statuses = within(document.querySelector(".profile-statuses") as HTMLElement);
    expect(statuses.getByText(ru.portal.catalogue.tier.tier_2)).toBeTruthy();
    expect(statuses.getByText(ru.portal.catalogue.freshActive)).toBeTruthy();
    expect(screen.queryByText(ru.company.pending)).toBeNull();

    const k = ru.portal.company.kv;
    expect(field(k.bin)).toContain("240100000001");
    // Регион — в мета-строке шапки профиля.
    expect(document.querySelector(".profile-meta")?.textContent).toContain("KZ-ATY");
    expect(field(k.employees)).toMatch(/^1\s240$/);
    // Основной код ТН ВЭД — первым (раздел «Продукция»).
    expect(section("products").textContent).toContain("7308909809, 7308100000");
    expect(field(k.recordStatus)).toBe(ru.portal.catalogue.unifiedIn);
    expect(field(k.survey)).toBe(k.surveyDone);
    expect(field(k.largeOperators)).toBe("2 из 3");

    const docs = within(section("docs"));
    expect(docs.getByText("ISO 9001").closest("article")?.textContent).toContain("Действует до 12.11.2027");
    expect(docs.getByText("API 6D").closest("article")?.textContent).toContain(ru.portal.company.validityNone);

    expect(field(k.companyPhone)).toContain(OPERATOR_PAGE.companyPhone);
    expect(field(k.contactEmail)).toContain(OPERATOR_PAGE.companyEmail);
    // Контактное лицо — в «Контактах», основным.
    const focal = section("contacts").querySelector(".profile-contact-primary") as HTMLElement;
    expect(focal.querySelector(".profile-contact-primary-badge")?.textContent).toBe(ru.portal.company.focal);
    for (const value of Object.values(FOCAL_POINT)) expect(focal.textContent).toContain(value);

    // Меню: на странице компании активен пункт «Производители» (каталог).
    // Ссылка с тем же названием есть и в крошках профиля: меню — остальные.
    const [manufacturers, ...rest] = screen
      .getAllByRole("link", { name: ru.portal.shell.manufacturers })
      .filter((link) => !link.closest(".profile-breadcrumbs"));
    expect(rest).toHaveLength(0);
    expect(manufacturers!.getAttribute("href")).toBe("/catalog");
    expect(manufacturers!.classList.contains("active")).toBe(true);
    expect(manufacturers!.getAttribute("aria-current")).toBe("page");
  });

  it("наблюдатель: телефон и email компании есть, focal point нет (GEN-13)", async () => {
    for (const body of [OBSERVER_PAGE, OPERATOR_PAGE]) {
      // Второй ответ — с focal point: интерфейс всё равно прячет его по матрице прав.
      stubCompany("observer", body);
      renderRoute(`/companies/${ID}`, { locale: "en" });

      expect(await screen.findByRole("heading", { level: 1, name: OBSERVER_PAGE.nameEn })).toBeTruthy();
      expect(screen.getByText(OBSERVER_PAGE.nameRu)).toBeTruthy();
      expect(field(en.portal.company.kv.companyPhone)).toContain(OBSERVER_PAGE.companyPhone);
      expect(field(en.portal.company.kv.contactEmail)).toContain(OBSERVER_PAGE.companyEmail);
      expect(screen.getAllByText(en.portal.catalogue.tier.tier_2).length).toBeGreaterThan(0);
      expect(section("contacts").querySelector(".profile-contact-primary")).toBeNull();
      expect(screen.queryByText(FOCAL_POINT.fullName)).toBeNull();
      cleanup();
    }
  });

  it("pending changes — отметка (OPR-11)", async () => {
    stubCompany("operator", { ...OPERATOR_PAGE, pendingChanges: true, focalPoint: null, companyEmail: null });
    renderRoute(`/companies/${ID}`, { locale: "en" });

    expect(await screen.findByText(en.company.pending)).toBeTruthy();
    // Нет контактного лица и email: строка email — прочерк, «Контакты» — пустое состояние (карточки-заглушки нет).
    expect(field(en.portal.company.kv.contactEmail)).toBe("—");
    expect(section("contacts").textContent).toContain(en.portal.company.contactsEmpty);
    expect(section("contacts").querySelector("article")).toBeNull();
  });

  it("дата верификации через useFormat на kk", async () => {
    stubCompany("operator", { ...OPERATOR_PAGE, certificates: [] });
    renderRoute(`/companies/${ID}`);

    expect(await screen.findByRole("heading", { level: 1, name: OPERATOR_PAGE.nameRu })).toBeTruthy();
    // 20:00 UTC 11.11 — уже 12.11 в Алматы.
    expect(field(kk.portal.company.kv.verified)).toContain("12.11.2026");
    expect(field(kk.portal.company.kv.employees)).toMatch(/^1\s240$/);
    expect(section("docs").textContent).toContain(kk.portal.company.documentsEmpty);
  });

  it("404 — пусто со ссылкой в каталог, сбой — сообщение и повтор (OPR-08)", async () => {
    stubCompany("operator", problem(404, "not_found"));
    let { user } = renderRoute(`/companies/${ID}`, { locale: "en" });

    expect(await screen.findByText(en.company.notFound)).toBeTruthy();
    const page = within(screen.getByRole("main"));
    // Пусто: заголовок набора, пояснение и ссылка-кнопка «Вернуться в каталог» (перенос F.views.op03).
    expect(page.getByRole("heading", { name: en.portal.company.notFound })).toBeTruthy();
    const toCatalog = page.getByRole("link", { name: en.portal.company.backToCatalogue });
    expect(toCatalog.getAttribute("href")).toBe("/catalog");
    expect(toCatalog.className.split(/\s+/)).toContain("button--primary");
    expect(screen.queryByRole("button", { name: en.common.retry })).toBeNull();
    cleanup();

    let fail = true;
    const api = stubApi({
      "GET /api/auth/me": { body: me("operator") },
      [`GET ${URL_PATH}`]: () =>
        fail
          ? Response.json({ status: 503, code: "unavailable", title: "unavailable" }, { status: 503 })
          : Response.json(OPERATOR_PAGE),
    });
    ({ user } = renderRoute(`/companies/${ID}`, { locale: "en" }));

    expect(await screen.findByText(en.company.loadError)).toBeTruthy();
    // Сбой чтения — ErrorState набора: сообщение и «Повторить» (OPR-08).
    expect(document.querySelector(".error-retry")).toBeTruthy();
    expect(screen.queryByText(en.company.notFound)).toBeNull();
    fail = false;
    await user.click(screen.getByRole("button", { name: en.common.retry }));
    expect(await screen.findByRole("heading", { level: 1, name: OPERATOR_PAGE.nameEn })).toBeTruthy();
    expect(api.mock.calls.filter(([url]) => String(url) === URL_PATH)).toHaveLength(2);
  });

  it("адрес с неверным id: API отвечает 400 — «не найдено», без повтора", async () => {
    stubApi({
      "GET /api/auth/me": { body: me("operator") },
      "GET /api/v1/catalog/companies/123": problem(400, "validation"),
    });
    renderRoute("/companies/123", { locale: "en" });

    expect(await screen.findByText(en.company.notFound)).toBeTruthy();
    expect(
      within(screen.getByRole("main")).getByRole("link", { name: en.portal.company.backToCatalogue }).getAttribute("href"),
    ).toBe("/catalog");
    expect(screen.queryByText(en.company.loadError)).toBeNull();
    expect(screen.queryByRole("button", { name: en.common.retry })).toBeNull();
  });

  it("ровно один заголовок вкладки — название компании", async () => {
    stubCompany("operator", OPERATOR_PAGE);
    renderRoute(`/companies/${ID}`, { locale: "ru" });

    expect(await screen.findByRole("heading", { level: 1, name: OPERATOR_PAGE.nameRu })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe(`${OPERATOR_PAGE.nameRu} · ${ru.common.appName}`));
    expect(document.querySelectorAll("title")).toHaveLength(1);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });
});
