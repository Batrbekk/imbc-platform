import { createElement } from "react";
import type { AgarCdpProductOption, AgarCdpRecordView, Role } from "@imbc/contracts";
import { AgarCdpPage } from "@/features/agar-cdp/page";
import { renderRoute } from "./render";
import { stubApi, type ApiReply } from "./api";
import { me, uuid, file, TIME, NEW_TIME } from "./survey";
export { uuid, TIME, NEW_TIME, file, me };
export const PROFILE = uuid(900),
  ORG = uuid(901),
  PRODUCT = uuid(902),
  RECORD = uuid(903),
  REV = uuid(904),
  URL = `/imbc/profiles/${PROFILE}/agar-cdp`,
  BASE = `/api/v1/profiles/${PROFILE}/agar-cdp`;
export function product(patch: Partial<AgarCdpProductOption> = {}): AgarCdpProductOption {
  return {
    productLineIdentityId: PRODUCT,
    nameEn: "Demo pressure vessels",
    nameRu: "Демо сосуды давления",
    sectionRevisionId: REV,
    isCurrent: true,
    descriptorSource: "current",
    recordId: RECORD,
    ...patch,
  };
}
export function row(patch: Partial<AgarCdpRecordView> = {}): AgarCdpRecordView {
  return {
    id: RECORD,
    profileId: PROFILE,
    organizationId: ORG,
    productLineIdentityId: PRODUCT,
    kind: "agar",
    status: "shortlisted",
    executionPercent: "12.50",
    comment: "Demo internal comment",
    reportFileId: null,
    reportFileVersionId: null,
    reportFileVersionNumber: null,
    requestedByManufacturer: false,
    source: "expert",
    recordedBy: uuid(102),
    recordedByName: "Demo original SME",
    createdAt: TIME,
    updatedAt: TIME,
    needsReconciliation: false,
    report: null,
    ...patch,
  };
}
export function page(rows: AgarCdpRecordView[] = [row()], canEdit = true) {
  return {
    profileId: PROFILE,
    organizationId: ORG,
    organizationName: "Demo hidden manufacturer",
    canEdit,
    items: rows,
    total: rows.length,
    offset: 0,
    limit: 25,
  };
}
export function optionPage(items: AgarCdpProductOption[] = [product()]) {
  return {
    profileId: PROFILE,
    organizationId: ORG,
    sectionRevisionId: REV,
    items,
    total: items.length,
    offset: 0,
    limit: 25,
  };
}
export function setup({
  role = "expert",
  record = row(),
  overrides = {},
  entry = URL,
  whole = false,
  locale = "en",
}: {
  role?: Role;
  record?: AgarCdpRecordView | null;
  overrides?: Record<string, ApiReply>;
  entry?: string;
  whole?: boolean;
  locale?: "en" | "ru" | "kk";
} = {}) {
  const option = product({ recordId: record?.id ?? null });
  const fetch = stubApi({
    "GET /api/auth/me": { body: me(role) },
    [`GET ${BASE}`]: { body: page(record ? [record] : [], role === "expert") },
    [`GET ${BASE}/product-options`]: (url) =>
      new Response(JSON.stringify({ ...optionPage([option]), limit: url.searchParams.has("ids") ? 100 : 25 }), {
        headers: { "content-type": "application/json" },
      }),
    [`GET ${BASE}/${RECORD}`]: { body: record },
    [`GET ${BASE}/${RECORD}/history`]: { body: { items: [], nextCursor: null } },
    ...overrides,
  });
  const rendered = renderRoute(entry, {
    locale,
    ...(whole
      ? {}
      : {
          routes: [
            {
              path: new globalThis.URL(entry, "http://local").pathname,
              element: createElement(AgarCdpPage, { profileId: PROFILE }),
            },
            { path: "/away", element: createElement("h1", null, "Demo destination") },
          ],
        }),
  });
  return { ...rendered, fetch };
}
