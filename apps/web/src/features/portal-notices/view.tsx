import {type Role} from "@imbc/contracts";
import {useEffect,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {Link,useLocation,useSearchParams} from "react-router";
import {useTranslations} from "use-intl";
import {Switch} from "@/components/ui/switch";
import {useFormat} from "@/i18n/format";
import {useMe,type Me} from "@/lib/session";
import {Icon} from "@/portal/ui/icon";
import {Button,buttonClass} from "@/portal/ui/button";
import {PortalPageTitle} from "@/portal/ui/page-title";
import {useSmallScreen} from "@/portal/ui/use-small-screen";
import {scope,useStream,useNoticeActions,useSettings} from "./stream";
const code:Record<Role,string>={operator:"OP",expert:"SME",director:"GD",administrator:"ADM",observer:"OBS",manufacturer:"MFR"};
export function NoticeBell({me,open,onToggle,onClose}:{me:Me;open:boolean;onToggle:()=>void;onClose:()=>void}){
 const t=useTranslations("portalNotices"),f=useFormat(),feed=useStream(me,5,0,true),actions=useNoticeActions(me),panel=useRef<HTMLElement>(null),loc=useLocation();
 const data=feed.isError?undefined:feed.data,small=useSmallScreen(),ts=useTranslations("portal.shell"),drawer=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const dialog=drawer.current;if(small&&dialog){if(open&&!dialog.open)dialog.showModal();else if(!open&&dialog.open)dialog.close()}if(open)panel.current?.querySelector<HTMLElement>("button,a")?.focus({preventScroll:true})},[open,small]);
 const content=( <section id="notifications-popover" className="notification-popover" hidden={!open} ref={panel} role={small?undefined:"dialog"} aria-label={t("title")}>
 <div className="notification-header"><div className="notification-header-line"><h2 id={small?"mobile-notification-title":undefined} className="notification-title">{t("title")}</h2>{small&&<button type="button" className="button button--ghost mobile-notification-close" aria-label={ts("close")} onClick={onClose}><Icon name="x"/></button>}</div></div>
 <div className="notification-list thin-scroll" role="list">{data?.items.map(n=><div role="listitem" key={n.id}><button type="button" className="notification-row" data-read={String(n.read)} disabled={actions.busy} onClick={()=>void actions.mark(n.id,n.destination).then(ok=>{if(ok)onClose()})}><span className={n.read?"notification-dot-slot":"notification-dot"} aria-hidden="true"/><span><span className="notification-row-title">{t("events."+n.event)}</span><span className="notification-row-sub">{t("categories."+n.category)}</span><span className="notification-row-date">{f.dateNumeric(n.createdAt)} {n.emailDelivered&&t("sent")}</span></span></button></div>)}
 {!data?.items.length&&<p className="notification-empty" role="status">{t(feed.isError?"error":!data?"loading":"empty")}</p>}</div>
 {actions.failed&&<p role="alert">{t("openError")}</p>}
 <div className="notification-footer"><Link className={buttonClass({small:true})} onClick={onClose} to="/notifications">{t("all")} <Icon name="arrow-right"/></Link></div></section>);
 return <div id="notifications-anchor" className="notifications-anchor">
 <button id="notification-bell-btn" className="shell-utility-button relative" type="button" aria-label={data?.unread?t("unread",{count:data.unread}):t("title")} aria-haspopup="dialog" aria-controls="notifications-popover" aria-expanded={open} aria-current={loc.pathname==="/notifications"?"page":undefined} onClick={onToggle}>
 <Icon name="bell"/><span id="notification-count" className={"shell-notification-badge"+(data?.unread?"":" hidden")} aria-hidden="true">{data?.unread??0}</span></button>
 {small?createPortal(<dialog ref={drawer} className="mobile-notification-drawer" aria-labelledby="mobile-notification-title" onCancel={onClose}
 onClick={e=>{if(e.target===e.currentTarget)onClose()}}>{content}</dialog>,document.body):content}</div>;
}
export function NoticesPage(){const me=useMe({revalidateSensitiveView:true}),t=useTranslations("portalNotices");return me.isError||!me.data?<p role="status">{t(me.isError?"error":"loading")}</p>:<Inbox key={scope(me.data)} me={me.data}/>}
function Inbox({me}:{me:Me}){
 const t=useTranslations("portalNotices"),f=useFormat(),small=useSmallScreen(),[search,set]=useSearchParams(),[offset,O]=useState(0),limit=20,feed=useStream(me,limit,offset),actions=useNoticeActions(me),settings=search.get("settings")==="1";
 const data=feed.isError?undefined:feed.data;
 return <section className="notification-page space-y-4" data-screen={code[me.user.role]+"-notifications"}><PortalPageTitle title={t(settings?"settings":"title")} actions={<>
 {!settings&&!small&&!!data?.unread&&<Button label={t("readAll")} icon="checks" disabled={actions.busy} onClick={()=>void actions.mark()}/>}
 <Button label={t(settings?"all":"settings")} icon={settings?"arrow-left":"gear"} onClick={()=>set(settings?{}:{settings:"1"})}/></>}/>
 {settings?<Preferences me={me}/>:<>
 {actions.failed&&<p role="alert">{t("openError")}</p>}
 {!data?<div role="status">{t(feed.isError?"error":"loading")} {feed.isError&&<Button label={t("retry")} onClick={()=>void feed.refetch()}/>}</div>:
 <><div className="notification-page-list" data-cabinet-result="personal-notices">{data.items.map(n=><article key={n.id} className="notification-card" data-read={String(n.read)} data-notification-id={n.id}><span aria-hidden="true" className={n.read?"notification-dot-slot":"notification-dot"}/><div className="min-w-0"><div className="notification-card-heading"><h2>{t("events."+n.event)}</h2>{n.emailDelivered&&<span className="notification-card-meta">{t("sent")}</span>}</div><p className="notification-card-copy">{t("categories."+n.category)}</p></div><div className="notification-card-tools"><time className="notification-card-time" dateTime={n.createdAt}>{f.dateNumeric(n.createdAt)}</time><Button small disabled={actions.busy} label={t("open")} icon="arrow-right" onClick={()=>void actions.mark(n.id,n.destination)}/></div></article>)}{!data.items.length&&<p className="notification-empty">{t("empty")}</p>}</div>
 {(offset>0||data.total>limit)&&<div className="notification-toolbar"><Button label={t("prev")} disabled={!offset} onClick={()=>O(Math.max(0,offset-limit))}/><Button label={t("next")} disabled={offset+limit>=data.total} onClick={()=>O(offset+limit)}/></div>}</>}</>}
 </section>
}
function Preferences({me}:{me:Me}){const t=useTranslations("portalNotices"),{read,busy,error,save}=useSettings(me),small=useSmallScreen();if(read.isError||!read.data)return <p role="status">{t(read.isError?"error":"loading")} {read.isError&&<Button label={t("retry")} onClick={()=>void read.refetch()}/>}</p>;
 return <div className="notification-page-list"><p className="section-subtitle">{t("settingsHint")}</p>{error&&<p role="alert">{t(error)}</p>}
 {read.data.items.map(p=><article key={p.category} className="panel p-4 space-y-3"><h2 className="font-semibold">{t("categories."+p.category)}</h2>
 {(["inApp","email"] as const).filter(c=>c==="inApp"||p.emailConfigurable).map(c=><label key={c} className="flex items-center gap-3"><Switch checked={p[c]} disabled={busy||small} aria-label={t(c)+" · "+t("categories."+p.category)} onCheckedChange={value=>void save(p.category,c==="inApp"?value:p.inApp,c==="email"?value:p.email,p.version)}/><span>{t(c)}</span></label>)}</article>)}</div>
}
