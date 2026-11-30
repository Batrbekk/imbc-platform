import type { CatalogPage, InternalCatalogPage } from "@imbc/contracts";
import { createContext } from "react";

import type { RowMenuItem } from "@/portal/ui/row-menu";

/** Строка публичной или внутренней выдачи; сводка продукции есть только у публичной (OPR-06). */
export type CatalogueRow = CatalogPage["items"][number] | InternalCatalogPage["items"][number];
export type CatalogueMenuItems = (row: CatalogueRow, small: boolean) => RowMenuItem[];

/** Дополнительные пункты меню кабинета: у администратора — деактивация/восстановление. Права проверяет сервер. */
export const CatalogueMenuExtras = createContext<CatalogueMenuItems | null>(null);
