import { z } from 'zod';
const count = z.int().nonnegative();
export const directorSummarySchema = z.strictObject({
  verification: z
    .strictObject({ total: count, verified: count, unverified: count })
    .refine((row) => row.total === row.verified + row.unverified),
  inquiries: z
    .strictObject({ total: count, waiting: count, replied: count, closedWithoutReply: count.optional() })
    .refine((row) =>
      row.closedWithoutReply === undefined
        ? row.waiting + row.replied <= row.total
        : row.waiting + row.replied + row.closedWithoutReply === row.total,
    ),
  surveys: z.strictObject({ current: count, previous: count }),
  generatedAt: z.iso.datetime(),
});
export type DirectorSummary = z.output<typeof directorSummarySchema>;
