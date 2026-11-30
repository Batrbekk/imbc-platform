import {useState} from "react";
import {useTranslations} from "use-intl";
import type {Me} from "@/lib/session";
import {Badge} from "@/portal/ui/badge";
import {GhostButton,Button} from "@/portal/ui/button";
import {Property} from "@/portal/ui/property";
import {Panel} from "@/portal/ui/panel";
import {personInitials} from "@/portal/ui/format";
import {CompanyLogo} from "@/portal/ui/logo";
import {Link} from "react-router";
export function AccountDetails({me}:{me:Me}){
 const t=useTranslations("account"),names=useTranslations("roles"),ui=useTranslations("portal.ui"),[copied,C]=useState<"copied"|"copyError"|null>(null);
 const u=me.user, producer=u.role==="manufacturer",org=me.organizationName,display=u.fullName?.trim()||null;
 const email=producer?<a href={"mailto:"+u.email} className="font-medium text-primary">{u.email}</a>:<span className="inline-flex items-center gap-2 break-all">{u.email}{u.role==="operator"&&<GhostButton icon="copy" label={t("copyEmail")} onClick={async()=>{try{await navigator.clipboard.writeText(u.email);C("copied")}catch{C("copyError")}}}/>}</span>;
 // ГД (`director.js account`): четыре строки без кружка с инициалами, роль текстом; SME (`sme.js account`): роль и Email, имя — в заголовке панели.
 if(u.role==="director")return <div className="space-y-4" data-cabinet-result="personal-account" data-account-role={u.role}><Property label={t("name")}>{display??ui("notSpecified")}</Property><Property label={t("organization")}><span translate="no">{org||ui("notSpecified")}</span></Property><Property label={t("email")}>{u.email}</Property><Property label={t("role")}>{names(u.role)}</Property></div>;
 if(u.role==="expert")return <div className="space-y-4" data-cabinet-result="personal-account" data-account-role={u.role}><Property label={t("role")}>{names(u.role)}</Property><Property label={t("email")}>{u.email}</Property></div>;
 return <div className={producer?"space-y-4":"space-y-5"} data-cabinet-result="personal-account" data-account-role={u.role}>
 {producer?<><CompanyLogo name={org} large/><Property label={t("name")}>{display}</Property></>:<div className="flex items-center gap-3"><span className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-slate-100 border border-slate-200 text-slate-800 text-sm font-semibold" aria-hidden="true">{personInitials(display)||"—"}</span><h3 className="text-base font-semibold text-slate-900">{display??ui("notSpecified")}</h3></div>}
 <Property label={t("organization")}><span translate="no">{org||ui("notSpecified")}</span></Property>
 {producer?<><Property label={t("email")}>{email}</Property><Property label={t("role")}><Badge tone="info" label={names(u.role)}/></Property></>:<><Property label={t("role")}><Badge tone="info" label={names(u.role)}/></Property><Property label={t("email")}>{email}</Property></>}
 {copied&&<p role="status">{t(copied)}</p>}</div>
}
export function AccountPanel({me,close}:{me:Me;close:()=>void}){const t=useTranslations("portal.shell"),acct=useTranslations("account");return <Panel open onClose={close} title={me.user.role==="expert"&&me.user.fullName?.trim()?me.user.fullName.trim():t(me.user.role==="observer"?"account":"myProfile")} icon="user-circle" dirty={false} footer={<><Link to="/account" className="font-medium text-primary" onClick={close}>{acct("security")}</Link><Button label={t("close")} onClick={close} data-fa="close-panel"/></>}><AccountDetails me={me}/></Panel>}
