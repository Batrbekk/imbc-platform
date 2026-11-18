import { entryDisplayName,type LpsOperatorReference } from "@imbc/contracts";
export const operatorLpsName=(ref:LpsOperatorReference,locale:string)=>entryDisplayName(ref.names,locale as "en"|"ru"|"kk",ref.code);
