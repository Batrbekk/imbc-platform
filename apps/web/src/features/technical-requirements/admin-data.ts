import {
  dictionaryChoicesPageSchema,
  preparedTechnicalRequirementsStatement,
  technicalRequirementsAdminDetailSchema,
  technicalRequirementsAdminListSchema,
  technicalRequirementsCreateInputSchema,
  technicalRequirementsFileReceiptSchema,
  technicalRequirementsProductSchema,
  technicalRequirementsRemoveInputSchema,
  technicalRequirementsRenameInputSchema,
  technicalRequirementsRetireInputSchema,
  type DictionaryChoice,
  type TechnicalRequirementsAdminDetail,
  type TechnicalRequirementsKind,
} from "@imbc/contracts";

import { api, ApiError } from "@/lib/api";

export type Reviewer = TechnicalRequirementsAdminDetail["reviewer"];
export type Product = TechnicalRequirementsAdminDetail["product"];
export type RequirementsFile = TechnicalRequirementsAdminDetail["history"][number];
export type Maintenance =
  | { type: "create"; commodityGroupId: string; label: string }
  | { type: "rename"; product: Product; label: string }
  | { type: "retire"; product: Product }
  | { type: "upload"; product: Product; kind: TechnicalRequirementsKind; file: File }
  | { type: "remove"; product: Product; kind: TechnicalRequirementsKind };

export const adminRequirementsRoute = "/admin/technical-requirements";
const endpoint = "/v1/admin/technical-requirements/products";
export const currentAdminView = {
  staleTime: 0,
  refetchOnMount: "always",
  refetchOnReconnect: "always",
  refetchOnWindowFocus: "always",
  retry: false,
  gcTime: 0,
} as const;
const scopeChanged = () => new ApiError(409, "technical_requirements_reviewer_changed", "Administrator changed");
function sameReviewer<T extends { reviewer: Reviewer }>(part: T, expected: Reviewer): T {
  if (
    part.reviewer.expectedAccountId !== expected.expectedAccountId ||
    part.reviewer.expectedOrganizationId !== expected.expectedOrganizationId
  )
    throw scopeChanged();
  return part;
}

const pageQuery = (reviewer: Reviewer, after: string | null) =>
  `?${new URLSearchParams({ ...reviewer, ...(after ? { after } : {}) })}`;

export const activeDocument = (product: Product, kind: TechnicalRequirementsKind) =>
  product.files.find((file) => file.kind === kind && file.removedAt === null);

export async function adminProducts(reviewer: Reviewer, after: string | null, signal: AbortSignal) {
  return sameReviewer(
    technicalRequirementsAdminListSchema.parse(await api<unknown>(endpoint + pageQuery(reviewer, after), { signal })),
    reviewer,
  );
}

export async function adminProduct(reviewer: Reviewer, product: string, after: string | null, signal: AbortSignal) {
  const result = sameReviewer(
    technicalRequirementsAdminDetailSchema.parse(
      await api<unknown>(`${endpoint}/${product}${pageQuery(reviewer, after)}`, { signal }),
    ),
    reviewer,
  );
  if (result.product.id !== product) throw scopeChanged();
  return result;
}

export async function commodityGroups(locale: string, signal: AbortSignal): Promise<DictionaryChoice[]> {
  const choices = new Map<string, DictionaryChoice>();
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({ lang: locale, pageSize: "100", page: String(page) });
    const next = dictionaryChoicesPageSchema.parse(
      await api<unknown>(`/v1/dictionaries/commodity_group/choices?${query}`, { signal }),
    );
    const before = choices.size;
    for (const item of next.items) choices.set(item.id, item);
    if (choices.size >= next.total || choices.size === before) return [...choices.values()];
  }
}

export async function maintainRequirements(reviewer: Reviewer, change: Maintenance): Promise<string> {
  if (change.type === "create") {
    return technicalRequirementsProductSchema.parse(
      await api<unknown>(endpoint, {
        method: "POST",
        json: technicalRequirementsCreateInputSchema.parse({
          ...reviewer,
          commodityGroupId: change.commodityGroupId,
          productLabel: change.label,
        }),
      }),
    ).id;
  }
  const { product } = change;
  const requested = `${endpoint}/${product.id}`;
  if (change.type === "rename" || change.type === "retire") {
    const json =
      change.type === "rename"
        ? technicalRequirementsRenameInputSchema.parse({
            ...reviewer,
            expectedProductLabel: product.productLabel,
            productLabel: change.label,
          })
        : technicalRequirementsRetireInputSchema.parse({
            ...reviewer,
            expectedProductLabel: product.productLabel,
            expectedStrFileId: activeDocument(product, "str")?.id ?? null,
            expectedKtreFileId: activeDocument(product, "ktre")?.id ?? null,
          });
    const saved = technicalRequirementsProductSchema.parse(
      await api<unknown>(`${requested}/${change.type}`, { method: "POST", json }),
    );
    if (saved.id !== product.id) throw scopeChanged();
    return saved.id;
  }
  const expectedCurrentFileId = activeDocument(product, change.kind)?.id;
  const target = `${requested}/files/${change.kind}/${change.type}`;
  let raw: unknown;
  if (change.type === "upload") {
    const body = new FormData();
    body.set("expectedAccountId", reviewer.expectedAccountId);
    body.set("expectedOrganizationId", reviewer.expectedOrganizationId);
    body.set("expectedCurrentFileId", expectedCurrentFileId ?? "none");
    body.set("statement", preparedTechnicalRequirementsStatement);
    body.set("file", change.file);
    raw = await api<unknown>(target, { method: "POST", body });
  } else {
    if (!expectedCurrentFileId) throw new ApiError(409, "technical_requirements_changed", "Current document changed");
    const json = technicalRequirementsRemoveInputSchema.parse({ ...reviewer, expectedCurrentFileId });
    raw = await api<unknown>(target, { method: "POST", json });
  }
  const receipt = technicalRequirementsFileReceiptSchema.parse(raw);
  if (receipt.productId !== product.id || receipt.kind !== change.kind) throw scopeChanged();
  return product.id;
}

export function requirementsAdminIssue(
  error: unknown,
): "notAllowed" | "superseded" | "missing" | "duplicate" | "invalid" | "badPdf" | "temporary" {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) return "notAllowed";
    if (["technical_requirements_changed", "technical_requirements_reviewer_changed"].includes(error.code))
      return "superseded";
    if (error.code === "technical_requirements_product_exists") return "duplicate";
    if (error.status === 404) return "missing";
    if (
      error.status === 413 ||
      error.status === 415 ||
      error.status === 422 ||
      error.code === "technical_requirements_pdf_unavailable"
    )
      return "badPdf";
    if (error.status === 400) return "invalid";
  }
  return "temporary";
}

export function adminAuthorityLost(error: unknown) {
  return (
    error instanceof ApiError &&
    ([401, 403].includes(error.status) || error.code === "technical_requirements_reviewer_changed")
  );
}
