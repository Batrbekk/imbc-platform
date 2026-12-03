import { useQuery } from "@tanstack/react-query";
import { portalForecastReadSchema } from "@imbc/contracts";
import { api } from "@/lib/api";
import { fh, polling, type ForecastScope } from "./publication-session";

/** The published PDFs by commodity of the current release (one cached read for the grid and the viewer). */
export function useForecastDocuments(scope: ForecastScope | undefined, editionId: string | undefined) {
  return useQuery({
    queryKey: ["forecast-documents", scope, editionId],
    queryFn: ({ signal }) =>
      api<unknown>("/v1/forecast/commodity-documents", { headers: fh(scope!), signal, passive: true }).then((r) =>
        portalForecastReadSchema.parse(r),
      ),
    enabled: !!scope && !!editionId,
    ...polling,
  });
}
/**
 * P2-20: whether a commodity of this edition has its PDF — `undefined` while unknown (loading, failed or another
 * release), so the grid only marks a missing file it is sure of.
 */
export function forecastPdfAvailable(data: ReturnType<typeof useForecastDocuments>["data"], editionId: string | undefined, commodityId: string): boolean | undefined {
  if (!data || !editionId || data.versionId !== editionId) return undefined;
  return data.items.some((x) => x.commodityId === commodityId && x.available);
}
