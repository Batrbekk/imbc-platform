import { z } from "zod";
import type { AgarCdpProductOption } from "@imbc/contracts";
import { profileScopeIdentity } from "@/features/profile/scope";
import type { Me } from "@/lib/session";
import { ApiError } from "@/lib/api";
export const identity = profileScopeIdentity;
export function staffAllowed(me?: Me) {
  return (
    !!me &&
    ["expert", "director"].includes(me.user.role) &&
    me.user.organizationType === "imbc" &&
    me.gates.mfa &&
    me.gates.responsibility
  );
}
export function terminal(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}
export function productName(product: Pick<AgarCdpProductOption, "nameEn" | "nameRu">, locale: string) {
  return (locale === "en" ? (product.nameEn ?? product.nameRu) : (product.nameRu ?? product.nameEn)) || null;
}
const schema = z.strictObject({
  offset: z
    .string()
    .regex(/^(?:0|[1-9][0-9]*)$/)
    .transform(Number)
    .pipe(z.number().max(1_000_000))
    .optional(),
  productOffset: z
    .string()
    .regex(/^(?:0|[1-9][0-9]*)$/)
    .transform(Number)
    .pipe(z.number().max(1_000_000))
    .optional(),
  product: z.uuid().optional(),
});
export function params(search: URLSearchParams) {
  const parsed = schema.safeParse(Object.fromEntries(search));
  return {
    valid: parsed.success && [...search.keys()].every((key) => search.getAll(key).length === 1),
    value: parsed.success
      ? {
          offset: parsed.data.offset ?? 0,
          productOffset: parsed.data.productOffset ?? 0,
          product: parsed.data.product ?? null,
        }
      : { offset: 0, productOffset: 0, product: null },
  };
}
