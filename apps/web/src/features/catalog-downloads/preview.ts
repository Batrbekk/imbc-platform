import { catalogFilterSchema } from "@imbc/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { type CatalogAuthority, readCatalog } from "./session-proof";

/**
 * Ответ `POST /v1/catalog/exports/preview` (`catalog-delivery.service.ts`, `preview`). Схемы в контрактах нет:
 * сервер собирает ответ сам, веб читает только то, что показывает диалог выгрузки (OPR-14).
 */
export const catalogExportPreviewSchema = z.strictObject({
  contractVersion: z.literal(2),
  rowCount: z.number().int().nonnegative(),
  profileCount: z.number().int().nonnegative(),
  snapshotTime: z.iso.datetime(),
  selectionBasis: z.enum(["visible_verified_products", "internal_matched_profiles_verified_products"]),
});
export type CatalogExportPreview = z.infer<typeof catalogExportPreviewSchema>;

/**
 * Счётчики выгрузки по тем же фильтрам, что и сама выгрузка. Идёт через `readCatalog`: тот же заголовок
 * `x-imbc-catalog-context` и тот же разбор 401/409 `catalog_context_changed`, что у поиска. Тело — сами
 * фильтры (сервер разбирает `catalogFilterSchema`, без обёртки `{ format, filters }` выгрузки).
 */
export async function previewCatalogExport(
  client: QueryClient,
  authority: CatalogAuthority,
  target: string,
  signal: AbortSignal,
): Promise<CatalogExportPreview> {
  const filters = catalogFilterSchema.parse(Object.fromEntries(new URLSearchParams(target)));
  const body = await readCatalog<unknown>(client, authority, "/v1/catalog/exports/preview", signal, {
    method: "POST",
    json: filters,
  });
  return catalogExportPreviewSchema.parse(body);
}
