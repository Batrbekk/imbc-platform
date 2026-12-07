import { ST_KZ_CERTIFICATE, isStKzCertificate } from "@imbc/contracts";

/** OPR-04: the catalogue has a single ST-KZ choice even when the dictionary supplies a legacy spelling. */
export function withStKzChoice<T extends { value: string | number; label: string }>(entries: T[], label: string) {
  return [{ value: ST_KZ_CERTIFICATE, label }, ...entries.filter((e) => !isStKzCertificate(String(e.value)))];
}
