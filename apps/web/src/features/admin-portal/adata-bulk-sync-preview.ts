// Предпросмотр кнопки «Запустить синхронизацию» Adata (решение владельца 06.12.2026, IMBC-07): число компаний и квоты
// считает сервер. Отдельно от компонента окна — правило react-refresh: файл компонента экспортирует только компоненты.
import { adminAdataBulkSyncPreviewSchema, type AdminAdataBulkSyncPreview } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";

export const ADATA_BULK_SYNC_PATH = "/v1/admin/portal/integrations/adata/sync";
export const ADATA_BULK_PREVIEW_KEY = ["admin", "integrations", "adata-sync"] as const;

/** Предпросмотр числа компаний; читается вместе с карточкой интеграций. */
export function useAdataBulkPreview() {
  return useQuery({
    queryKey: ADATA_BULK_PREVIEW_KEY,
    queryFn: async ({ signal }) => adminAdataBulkSyncPreviewSchema.parse(await api(ADATA_BULK_SYNC_PATH, { signal })),
    gcTime: 0,
    retry: false,
  });
}

/** Почему запускать нечего: нет компаний или нет квоты. `null` — запуск доступен. */
export function bulkBlock(preview: AdminAdataBulkSyncPreview | undefined): "noneEligible" | "quota" | null {
  if (!preview || preview.willQueue > 0) return null;
  return preview.eligible === 0 ? "noneEligible" : "quota";
}
