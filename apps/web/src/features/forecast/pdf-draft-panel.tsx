import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { forecastAdminVersionsSchema } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { api } from "@/lib/api";
import { useFormat } from "@/i18n/format";
import { Button } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";
import { ForecastEditionDesk } from "./edition-admin";
import type { ForecastScope } from "./publication-session";

// Existing releases are immutable: select the real staged workbook before changing its direction PDF.
export function PdfDraftPanel({scope,checking,close}:{scope:ForecastScope;checking:boolean;close:()=>void}) {
  const t=useTranslations("expertPublication"), a=useTranslations("forecastAdmin"), fmt=useFormat();
  const [pages,setPages]=useState<string[]>([]), [selected,select]=useState<string|null>(null);
  const before=pages.at(-1);
  const page=useQuery({queryKey:["forecast-admin-versions",scope.expectedAccountId,scope.expectedOrganizationId,before],gcTime:0,retry:false,enabled:!checking,
    queryFn:async({signal})=>{
      const query=new URLSearchParams({...scope,...(before?{before}:{})});
      const value=forecastAdminVersionsSchema.parse(await api<unknown>("/v1/imbc/forecast/versions?"+query,{signal}));
      if(value.reviewer.expectedAccountId!==scope.expectedAccountId || value.reviewer.expectedOrganizationId!==scope.expectedOrganizationId) throw Error("scope");
      return value;
    }});
  const drafts=page.data?.rows.filter(v=>v.state==="draft")??[];
  return <Panel open title={t("pdf")} icon="file-pdf" onClose={close}>
    {checking || page.isPending ? <p role="status">{a("loading")}</p> : page.isError ? <p role="alert">{a("failed")} <Button label={a("retry")} onClick={()=>void page.refetch()} /></p> : selected ? <ForecastEditionDesk scope={scope} version={selected} afterPublish={close} /> :
      <div className="space-y-4"><p>{t("draftHint")}</p>
      {!drafts.length && <p role="status">{t("noDrafts")}</p>}
      {drafts.map(v=><Button key={v.id} label={a("viewEdition",{year:String(v.horizonEndYear),date:fmt.dateTime(v.importedAt)})} onClick={()=>select(v.id)} />)}
      {before && <Button label={a("previous")} onClick={()=>setPages(p=>p.slice(0,-1))} />}
      {page.data?.nextBefore && <Button label={a("next")} onClick={()=>setPages(p=>[...p,page.data!.nextBefore!])} />}</div>}
  </Panel>;
}
