/** MAN-06: until source confirmation, use the registered organisation label used by the staff register. */
export function catalogCompanyNames(
  bin: string, organization: string, legal: string | null | undefined, alternate: string | null | undefined,
) {
  const known = (name: string | null | undefined) => {
    const value = name?.trim();
    return value && value !== bin ? value : undefined;
  };
  const nameRu = known(legal) ?? known(organization) ?? bin;
  const nameEn = known(alternate) ?? nameRu;
  return { nameRu, nameEn };
}
