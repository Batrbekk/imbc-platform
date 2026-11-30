import { entryDisplayName,type LpsOperatorReference,type LpsProjectDetails } from "@imbc/contracts";
export const operatorLpsName=(ref:LpsOperatorReference,locale:string)=>entryDisplayName(ref.names,locale as "en"|"ru"|"kk",ref.code);

/** «Производственная площадка» of the design: the project's cities and regions from the record. */
export function operatorProjectSite(details: LpsProjectDetails, locale: string): string {
  return details.locations
    .map((l) => [l.city, l.region ? operatorLpsName(l.region, locale) : null].filter(Boolean).join(", "))
    .filter(Boolean)
    .join("; ");
}
