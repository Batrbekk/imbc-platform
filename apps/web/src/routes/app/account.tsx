import {Link} from "react-router";
import {useLocale,useTranslations} from "use-intl";
import {PageTitle} from "@/components/app/page-title";
import {AccountDetails} from "@/features/portal-account/profile";
import {passwordResetUrl} from "@/lib/api";
import {useLogout,useMe} from "@/lib/session";
import {PortalPageTitle} from "@/portal/ui/page-title";
import {Button,buttonClass} from "@/portal/ui/button";
import {Icon} from "@/portal/ui/icon";
export function AccountPage(){
 const t=useTranslations("account"),auth=useTranslations("auth"),notify=useTranslations("portalNotices"),locale=useLocale(),me=useMe({revalidateSensitiveView:true}),logout=useLogout();
 return <section className="space-y-5" data-screen="account"><PageTitle title={t("title")}/><PortalPageTitle title={t("title")} subtitle={t("description")}/>
 {me.isError||!me.data?<p role="status">{notify(me.isError?"error":"loading")}</p>:<><section className="portal-card border border-border rounded-xl bg-white p-5"><AccountDetails me={me.data}/></section>
 <section className="portal-card border border-border rounded-xl bg-white p-5 space-y-4"><h2 className="section-title">{t("security")}</h2><p className="section-subtitle">{t("securityHint")}</p><div className="flex flex-wrap gap-2">
 <a className={buttonClass()} href={passwordResetUrl("/account",locale)}><Icon name="key"/>{t("resetPassword")}</a>
 <Link className={buttonClass()} to="/notifications?settings=1"><Icon name="bell"/>{notify("settings")}</Link>
 <Button label={auth("signOut")} icon="sign-out" disabled={logout.isPending} onClick={()=>logout.mutate()}/></div>{logout.isError&&<p role="alert">{auth("logoutError")}</p>}</section></>}</section>
}
