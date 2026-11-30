import type { ProductionPhotoDetail } from '@imbc/contracts';
import { sql, type SQLWrapper } from 'drizzle-orm';

/** Before 0098 a gallery row is an indoor photo with no caption. Read optional fields on the composite
 * instead of selecting missing columns; the same expression preserves the actual metadata after migration. */
export const productionPhotoDetailsSql = (row: SQLWrapper) => ({
  category: sql<ProductionPhotoDetail['category']>`coalesce(to_jsonb(${row})->>'category','inside')`,
  caption: sql<string | null>`to_jsonb(${row})->>'caption'`,
});
