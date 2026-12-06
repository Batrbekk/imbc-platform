import { z } from 'zod';
import { profileFileSchema } from './profile-files.js';
import { sectionReadSchema, sectionSaveInputSchema } from './profile-sections.js';

/** MAN-17–18: nullable partial drafts; the integer ceiling is PostgreSQL's storage boundary. */
export const personnelCountSchema = z.number().int().min(0).max(2_147_483_647).nullable();
const fileIdSchema = z.uuid().transform((id) => id.toLowerCase());

export const personnelWriteSchema = z
  .strictObject({
    managersCount: personnelCountSchema,
    engineersCount: personnelCountSchema,
    productionWorkersCount: personnelCountSchema,
    // P1-№6 (designer pack 1, 06.12.2026): the editor no longer shows «Из них нерезиденты»; MAN-18 is the single
    // «Количество не-граждан РК» field (`citizenCount` below). A current editor omits the residency count and the server
    // keeps the stored value (`preserveOmitted`); an editor opened before this change still sends it and is checked.
    nonresidentCount: personnelCountSchema.optional(),
    // Kept optional on writes so a browser opened before 0086 cannot erase a later saved answer.
    // MFR-01 / P2-10 (wave 2): the form enters non-citizens and writes citizens = total − non-citizens, so a negative
    // value means more non-citizens than staff; the refinement below names it (`noncitizen_exceeds_total`).
    citizenCount: z.number().int().max(2_147_483_647).nullable().optional(),
    organisationChartIds: z.array(fileIdSchema),
    cvFileIds: z.array(fileIdSchema),
  })
  .superRefine((input, ctx) => {
    if (input.citizenCount != null && input.citizenCount < 0)
      ctx.addIssue({ code: 'custom', message: 'noncitizen_exceeds_total', path: ['citizenCount'] });
    const counts = [input.managersCount, input.engineersCount, input.productionWorkersCount];
    if (counts.every((count) => count !== null)) {
      const total = counts.reduce<number>((sum, count) => sum + (count ?? 0), 0);
      if (input.citizenCount != null && input.citizenCount > total)
        ctx.addIssue({ code: 'custom', message: 'citizen_exceeds_total', path: ['citizenCount'] });
      if (input.nonresidentCount != null && input.nonresidentCount > total)
        ctx.addIssue({ code: 'custom', message: 'nonresident_exceeds_total', path: ['nonresidentCount'] });
    }
    const seen = new Set<string>();
    for (const field of ['organisationChartIds', 'cvFileIds'] as const)
      input[field].forEach((id, index) => {
        if (seen.has(id)) ctx.addIssue({ code: 'custom', message: 'duplicate_file', path: [field, index] });
        seen.add(id);
      });
  });
export type PersonnelWrite = z.infer<typeof personnelWriteSchema>;

/** A zero denominator or an unanswered census has no percentage. Residency is independent. */
export function personnelCitizenShare(total: number | null, citizens: number | null | undefined): number | null {
  return total !== null && total > 0 && citizens != null && citizens >= 0 && citizens <= total
    ? Math.round(100 * citizens / total) : null;
}
export const citizenShareSchema = z.number().int().min(0).max(100).nullable();

/** MAN-17: total is computed, never writable; file IDs stay stable across section revisions. */
export const personnelReadSchema = z.strictObject({
  editable: personnelWriteSchema,
  totalHeadcount: z
    .number()
    .int()
    .min(0)
    .max(3 * 2_147_483_647)
    .nullable(),
  citizenSharePct: citizenShareSchema.optional(),
  organisationCharts: z.array(profileFileSchema),
  cvs: z.array(profileFileSchema),
});
export type PersonnelRead = z.infer<typeof personnelReadSchema>;
export const ownPersonnelSchema = sectionReadSchema(personnelReadSchema);
export const savePersonnelSchema = sectionSaveInputSchema(personnelWriteSchema);
