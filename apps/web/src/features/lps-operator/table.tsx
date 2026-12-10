import { projectScopeName } from "../lps/scope-name";
import { LPS_OPERATOR_SORT_COLUMNS,type LpsOperatorEntry,type LpsOperatorQuery } from "@imbc/contracts";
import { EyeIcon } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Table,TableBody,TableCell,TableHead,TableHeader,TableRow } from "@/components/ui/table";
import { OperatorLpsValue } from "./values";
export function OperatorLpsTable({rows,query,sort,open}:{rows:LpsOperatorEntry[];query:LpsOperatorQuery;sort:(column:string)=>void;open:(id:string,trigger:HTMLElement)=>void}){
  const t=useTranslations("lpsOperator"),locale=useLocale();
  return <Table className="min-w-[1100px] table-fixed"><TableHeader><TableRow>{LPS_OPERATOR_SORT_COLUMNS.map((column,index)=><TableHead key={column} aria-sort={query.sort===column?query.direction==="asc"?"ascending":"descending":"none"} className={index===0?"sticky left-0 z-20 w-32 sm:w-48 bg-background":index===1?"sticky left-32 sm:left-48 z-20 w-40 sm:w-56 bg-background":"w-40"}><Button variant="ghost" className="max-w-full whitespace-normal text-left" onClick={()=>sort(column)}>{t(`columns.${column}`)}</Button></TableHead>)}<TableHead className="w-32">{t("details")}</TableHead></TableRow></TableHeader><TableBody>{rows.map(row=><TableRow key={row.id}>{LPS_OPERATOR_SORT_COLUMNS.map((column,index)=><TableCell key={column} className={`whitespace-pre-wrap wrap-anywhere align-top ${index===0?"sticky left-0 z-10 bg-background":index===1?"sticky left-32 sm:left-48 z-10 bg-background":""}`}><div className="line-clamp-3" title={column==="company"?row.company.name:column==="scopeDescription"?projectScopeName(row,locale):undefined}><OperatorLpsValue row={row} column={column}/></div></TableCell>)}<TableCell className="text-right"><Button className="ml-auto size-8 p-0 sm:h-8 sm:w-auto sm:px-2.5" variant="outline" aria-label={t("openDetails",{company:row.company.name})} onClick={event=>open(row.id,event.currentTarget)}><EyeIcon className="size-4 sm:hidden" aria-hidden="true"/><span className="max-sm:hidden">{t("details")}</span></Button></TableCell></TableRow>)}</TableBody></Table>;
}
