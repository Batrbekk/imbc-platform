import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { forecastAdminVersionsSchema } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { api } from "@/lib/api";
import { useFormat } from "@/i18n/format";
import { Badge } from "@/portal/ui/badge";
import { Button } from "@/portal/ui/button";
import { EmptyState } from "@/portal/ui/empty-state";
import { ErrorState } from "@/portal/ui/error-state";
import { Panel } from "@/portal/ui/panel";
import { ForecastEditionDesk } from "./edition-admin";
import { useForecastRoutes, type ForecastScope } from "./publication-session";

// Existing releases are immutable: select the real staged workbook before changing its direction PDF.
// Решение владельца 01.12.2026 (0113), P1-10: the current publication is listed too — a commodity without a PDF gets
// one later over the same private upload; an attached PDF is never replaced.
// Замечания владельца 06.12.2026 (UI consistency contract, Dialogs): окно той же ширины, что и соседнее «Загрузить
// версию прогноза», выпуски — список вариантов одинаковой ширины (название, дата импорта и состояние отдельно), в подвале
// «Отмена» и действие.
export function PdfDraftPanel({scope,checking,close}:{scope:ForecastScope;checking:boolean;close:()=>void}) {
  const t=useTranslations("expertPublication"), a=useTranslations("forecastAdmin"), ui=useTranslations("portal.ui"), fmt=useFormat();
  const name=useId();
  const [pages,setPages]=useState<string[]>([]), [selected,select]=useState<string|null>(null), [choice,choose]=useState<string|null>(null);
  const [publishSlot,setPublishSlot]=useState<HTMLDivElement|null>(null);
  const before=pages.at(-1), routes=useForecastRoutes();
  const page=useQuery({queryKey:["forecast-admin-versions",scope.expectedAccountId,scope.expectedOrganizationId,before],gcTime:0,retry:false,enabled:!checking,
    queryFn:async({signal})=>{
      const query=new URLSearchParams({...scope,...(before?{before}:{})});
      const value=forecastAdminVersionsSchema.parse(await api<unknown>(routes.api+"/versions?"+query,{signal}));
      if(value.reviewer.expectedAccountId!==scope.expectedAccountId || value.reviewer.expectedOrganizationId!==scope.expectedOrganizationId) throw Error("scope");
      return value;
    }});
  const drafts=page.data?.rows.filter(v=>v.state==="draft"||v.state==="current")??[];
  const chosen=drafts.find(v=>v.id===choice);
  const edition=selected?page.data?.rows.find(v=>v.id===selected):undefined;
  const footer=selected ? <>
      <Button icon="arrow-left" data-fa="pdf-drafts-back" label={t("backToDrafts")} onClick={()=>select(null)} />
      {edition?.state==="draft" ? <div ref={setPublishSlot} className="pub-footer-publish" /> : <Button primary label={ui("done")} data-fa="close-panel" />}
    </> : <>
      <Button label={ui("cancel")} data-fa="close-panel" />
      <Button primary label={t("continue")} data-fa="sme-pdf-edition" data-fv={chosen?.state} disabled={!chosen} onClick={()=>chosen&&select(chosen.id)} />
    </>;
  return <Panel open title={t("pdf")} icon="file-pdf" kind="forecast-pdf-drafts" dirty={false} onClose={close} footer={footer}>
    {checking || page.isPending ? <p role="status">{a("loading")}</p> : page.isError ? <ErrorState title={a("failed")} onRetry={()=>void page.refetch()} /> : selected ?
      <ForecastEditionDesk scope={scope} version={selected} afterPublish={close} actionsTarget={edition?.state==="draft"?publishSlot:undefined} /> :
      <div className="pdf-drafts">
        {!drafts.length ? <EmptyState icon="file-xls" title={t("noDraftsTitle")} subtitle={t("noDrafts")} /> :
        <fieldset className="pdf-draft-list">
          <legend className="section-subtitle">{t("draftHint")}</legend>
          {drafts.map(v=><label key={v.id} className="task-assignee pdf-draft-option" data-fv={v.state}>
            <input type="radio" name={name} value={v.id} checked={choice===v.id} onChange={()=>choose(v.id)} />
            <span className="pdf-draft-text">
              <strong>{t("draftTitle",{year:String(v.horizonEndYear)})}</strong>
              <small>{t("draftImported",{date:fmt.dateTime(v.importedAt)})}</small>
            </span>
            <Badge label={a(`versionStates.${v.state}`)} tone={v.state==="current"?"success":"neutral"} />
          </label>)}
        </fieldset>}
        {(before || page.data?.nextBefore) && <div className="pdf-draft-pages">
          {before && <Button icon="caret-left" label={a("previous")} onClick={()=>{choose(null);setPages(p=>p.slice(0,-1));}} />}
          {page.data?.nextBefore && <Button label={a("next")} onClick={()=>{choose(null);setPages(p=>[...p,page.data!.nextBefore!]);}} />}
        </div>}
      </div>}
  </Panel>;
}
