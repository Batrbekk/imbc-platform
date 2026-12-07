import { can } from "@imbc/contracts";
import { useCallback, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { useMe } from "@/lib/session";
import { Button } from "@/portal/ui/button";
import { useFormat } from "@/i18n/format";
import { CommodityPdfPanel } from "./commodity-pdf-panel";
import { toast } from "@/portal/ui/toast-store";
import { PortalPageTitle } from "@/portal/ui/page-title";
import { Tabs } from "@/portal/ui/tabs";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { StaffForecastPage } from "@/routes/app/manufacturer-forecast";
import { ImportForm } from "@/routes/app/admin-forecast-import";
import { Component as Requirements } from "@/routes/app/technical-requirements";

// SME-06: both tabs keep their own server-side account, scope and document checks.
export function StaffForecastWorkspace() {
  const me = useMe({revalidateSensitiveView:true});
  const [params, setParams] = useSearchParams();
  const shell = useTranslations("portal.shell"), t = useTranslations("expertPublication");
  const versions = useTranslations("forecastAdmin");
  const [openingFor, open] = useState<string | null>(null);
  const small = useSmallScreen(), fmt = useFormat(), grid = useTranslations("forecastGrid");
  const [pdfFor, openPdf] = useState<string|null>(null);
  const [stamp, setStamp] = useState<{identity:string;at:string|undefined}|null>(null);
  const user = me.data?.user;
  const identity = user ? user.id + ":" + user.organizationId : "";
  const edition = useCallback((at:string|undefined)=>setStamp(prev => prev?.identity===identity && prev.at===at ? prev : {identity,at}),[identity]);
  if (!me.isSuccess || !user || user.role !== "expert" || user.organizationType !== "imbc" || !can(user.role,"forecast.publish","f_forecast")) return <StaffForecastPage />;
  const tab = params.get("tab") === "standards" ? "standards" : "forecast";
  return <section className={tab==="forecast"?"space-y-4":"space-y-5"} data-screen="SME-06">
    <PageTitle title={shell("forecastAndStr")} />
    <PortalPageTitle title={shell("forecastAndStr")} subtitle={tab==="forecast" && stamp?.identity===identity && stamp.at ? grid("published",{date:fmt.date(stamp.at)}) : undefined} actions={!small && (tab==="forecast" ?
      <div className="sme-buttons"><Button primary icon="upload-simple" data-fa="sme-upload" data-fv="forecast" label={t("workbook")} onClick={()=>open(identity)} /><Button icon="file-pdf" data-fa="sme-upload" data-fv="pdf" label={t("pdf")} onClick={()=>openPdf(identity)} /></div> : null)} />
    <Tabs scope={shell("forecastAndStr")} items={[["forecast",shell("forecast")],["standards",shell("standards")]]} current={tab} onChange={value=>{
      open(null); openPdf(null); setParams(value==="standards"?{tab:"standards"}:{});
    }} />
    {tab === "standards" ? <Requirements expertWorkspace /> : <><StaffForecastPage embedded onEdition={edition} />
      <Link className="text-sm underline" to="/imbc/forecast/publication">{versions("savedEditions")}</Link></>}
    {tab === "forecast" && !small && pdfFor === identity && <CommodityPdfPanel key={identity} scope={{expectedAccountId:user.id,expectedOrganizationId:user.organizationId}} checking={me.fetchStatus!=="idle"} close={()=>openPdf(null)} saved={()=>{openPdf(null); toast(t("saved"));}} />}
    {tab === "forecast" && !small && openingFor === identity && <ImportForm key={identity} scope={{expectedAccountId:user.id,expectedOrganizationId:user.organizationId}} refresh={me.refetch} checkingIdentity={me.fetchStatus!=="idle"} portalClose={()=>open(null)} />}
  </section>;
}
