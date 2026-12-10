import { projectScopeName } from "../lps/scope-name";
import { type LpsOperatorEntry } from "@imbc/contracts";
import { useLocale,useTranslations } from "use-intl";
import { operatorLpsName } from "./name";
import { useFormat } from "@/i18n/format";
export function OperatorLpsValue({row,column}:{row:LpsOperatorEntry;column:string}){
  const t=useTranslations("lpsOperator"),locale=useLocale(),format=useFormat();
  if(column==="company")return row.company.name;
  if(column==="scopeDescription")return projectScopeName(row,locale);
  if(column==="status")return operatorLpsName(row.status,locale);
  if(column==="lastUpdatedOn")return row.lastUpdatedOn?format.date(row.lastUpdatedOn):t("unknown");
  if(column==="plannedLaunch")return row.plannedLaunch??t("unknown");
  const list=column==="regions"?row.regions:row.commodityGroups;
  return list.length?list.map(ref=><span key={ref.id} className="block">{operatorLpsName(ref,locale)}</span>):t("unknown");
}
