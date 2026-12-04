import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { forecastAdminVersionsSchema } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { api } from "@/lib/api";
import { useFormat } from "@/i18n/format";
import { Button } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";
import { ForecastEditionDesk } from "./edition-admin";
import { useForecastRoutes, type ForecastScope } from "./publication-session";

// Existing releases are immutable: select the real staged workbook before changing its direction PDF.
// Решение владельца 01.12.2026 (0113), P1-10: the current publication is listed too — a commodity without a PDF gets
// one later over the same private upload; an attached PDF is never replaced.
export function PdfDraftPanel({scope,checking,close}:{scope:ForecastScope;checking:boolean;close:()=>void}) {
  const t=useTranslations("expertPublication"), a=useTranslations("forecastAdmin"), fmt=useFormat();
  const [pages,setPages]=useState<string[]>([]), [selected,select]=useState<string|null>(null);
  const before=pages.at(-1), routes=useForecastRoutes();
  const page=useQuery({queryKey:["forecast-admin-versions",scope.expectedAccountId,scope.expectedOrganizationId,before],gcTime:0,retry:false,enabled:!checking,
    queryFn:async({signal})=>{
      const query=new URLSearchParams({...scope,...(before?{before}:{})});
      const value=forecastAdminVersionsSchema.parse(await api<unknown>(routes.api+"/versions?"+query,{signal}));
      if(value.reviewer.expectedAccountId!==scope.expectedAccountId || value.reviewer.expectedOrganizationId!==scope.expectedOrganizationId) throw Error("scope");
      return value;
    }});
  const drafts=page.data?.rows.filter(v=>v.state==="draft"||v.state==="current")??[];
  return <Panel open title={t("pdf")} icon="file-pdf" onClose={close}>
    {checking || page.isPending ? <p role="status">{a("loading")}</p> : page.isError ? <p role="alert">{a("failed")} <Button label={a("retry")} onClick={()=>void page.refetch()} /></p> : selected ? <ForecastEditionDesk scope={scope} version={selected} afterPublish={close} /> :
      <div className="space-y-4"><p>{t("draftHint")}</p>
      {!drafts.length && <p role="status">{t("noDrafts")}</p>}
      {drafts.map(v=><Button key={v.id} data-fa="sme-pdf-edition" data-fv={v.state} label={a("viewEdition",{year:String(v.horizonEndYear),date:fmt.dateTime(v.importedAt)})+(v.state==="current"?" · "+a("versionStates.current"):"")} onClick={()=>select(v.id)} />)}
      {before && <Button label={a("previous")} onClick={()=>setPages(p=>p.slice(0,-1))} />}
      {page.data?.nextBefore && <Button label={a("next")} onClick={()=>setPages(p=>[...p,page.data!.nextBefore!])} />}</div>}
  </Panel>;
}
