import {can,noticeEvents,type NoticeCategory,type NoticeEvent,type NoticeFeedItem,type NoticeSort,type Role} from "@imbc/contracts";
import {useDeferredValue,useEffect,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {Link,useLocation,useNavigate,useSearchParams} from "react-router";
import {useLocale,useTranslations} from "use-intl";
import {almatyIsoDate,useFormat} from "@/i18n/format";
import {useMe,type Me} from "@/lib/session";
import {Tabs} from "@/portal/ui/tabs";
import {Badge} from "@/portal/ui/badge";
import {Button,GhostButton,buttonClass} from "@/portal/ui/button";
import {Choice} from "@/portal/ui/choice";
import {SortGlyph} from "@/portal/ui/data-table";
import {EmptyState} from "@/portal/ui/empty-state";
import {ErrorState} from "@/portal/ui/error-state";
import {InlineReset,ResetButton} from "@/portal/ui/filter-chips";
import {Icon} from "@/portal/ui/icon";
import {MobileFilterDrawer} from "@/portal/ui/mobile-filter-drawer";
import {PortalPageTitle} from "@/portal/ui/page-title";
import {Pagination} from "@/portal/ui/pagination";
import {Panel} from "@/portal/ui/panel";
import {PeriodFilter} from "@/portal/ui/period-filter";
import {SearchInput} from "@/portal/ui/search-input";
import {SkeletonCards} from "@/portal/ui/skeleton";
import {toast} from "@/portal/ui/toast-store";
import {useSmallScreen} from "@/portal/ui/use-small-screen";
import {scope,useStream,useNoticeActions,useSettings,type FeedQuery} from "./stream";
import {DigestCard} from "@/features/portal-news/digest";
import {useDigestDraft,useSaveDigest} from "@/features/portal-news/digest-state";

/**
 * Уведомления портала по утверждённому прототипу (28.11.2026): у оператора — `js/roles/operator.js`
 * (вкладки, поиск, период, сортировка, «прочитано / непрочитано»), у производителя — `js/manufacturer-requests.js`,
 * у остальных ролей — `js/notifications.js` (business bell и страница). Текст события и объект приходят с сервера
 * (`GET /v1/notifications/feed`, 0094) и уже проверены правами получателя.
 */
const code:Record<Role,string>={operator:"OP",expert:"SME",director:"GD",administrator:"ADM",observer:"OBS",manufacturer:"MFR"};
type Variant="operator"|"manufacturer"|"business";
const variantOf=(role:Role):Variant=>role==="operator"?"operator":role==="manufacturer"?"manufacturer":"business";
type Tab="all"|"request"|"company"|"export"|"unread";
const TABS:readonly Tab[]=["all","request","company","export","unread"];
const GROUPS:Partial<Record<Tab,readonly NoticeEvent[]>>={request:["incoming","reply","diligence"],company:["surveyed"],export:["exportReady","subscription","subscriptionPause"]};
const ACCOUNT_TITLES:Record<string,string>={"account.invited":"invited","account.blocked":"blocked","nda.published":"nda","registration.created":"registration","pull_api.issued":"apiIssued","pull_api.revoked":"apiRevoked"};
const TITLED=new Set(["exportReady","subscription","news","forecast","standard"]);
/** Ключ заголовка (`portalNotices.…`) — как `notificationMatrix` прототипа для роли получателя. */
function titleKey(n:Pick<NoticeFeedItem,"event"|"kind"|"subject">,role:Role):string{
 switch(n.event){
  // N7: анонимный запрос Оператора приходит Производителю без `subject` (0094, OPR-28) — «Новый анонимный запрос».
  case "incoming":return "titles."+(role==="manufacturer"?(n.subject==="IMBC"?"imbcMessage":n.subject?"operatorRequest":"anonymousRequest"):role==="expert"?"imbcRequest":"imbcMessage");
  case "reply":return "titles."+(role==="operator"?"reply":role==="expert"?"followed":n.subject==="IMBC"?"imbcMessage":"requestMessage");
  case "diligence":return "titles."+(role==="expert"?"diligenceRequest":"diligenceReady");
  case "review":return "titles."+(n.kind==="changes"?"changesReview":"profileReview");
  case "assignment":return "titles."+(n.kind==="site_inspection"?"surveyTask":n.kind==="agar_assessment"?"agarTask":n.kind==="due_diligence"?"diligenceTask":"assignment");
  case "reviewResult":return "titles."+(n.kind==="verified"?"approved":n.kind==="returned"?"revision":n.kind==="changes"?"changesChecked":"approved");
  case "programme":return "titles."+(role==="director"?"agarProgramme":"agarStatus");
  case "standard":return n.kind==="str"?"titles.str":n.kind==="ktre"?"titles.ktre":"titles.standard";
  case "freshness":return n.kind==="second_notice"?"titles.freshnessSecond":n.kind==="unresponsive_notice"?"titles.freshnessUnresponsive":"events.freshness";
  case "account":return n.kind&&ACCOUNT_TITLES[n.kind]?"titles."+ACCOUNT_TITLES[n.kind]:"events.account";
  // N6 (0116): the manufacturer's own survey result; operators keep NOT-11 «Обновлены сведения об обследовании».
  case "surveyed":return role==="manufacturer"?"titles.surveyResult":"events.surveyed";
  default:return (TITLED.has(n.event)?"titles.":"events.")+n.event;
 }
}
/** Все заголовки, которыми событие может показаться роли: по ним поиск находит события на любой странице. */
function titleKeys(event:NoticeEvent,role:Role):string[]{
 const kinds:Record<string,(string|null)[]>={standard:["str","ktre",null],review:["profile","changes"],assignment:["site_inspection","agar_assessment","due_diligence",null],reviewResult:["verified","returned","changes"],freshness:["quarter_notice","second_notice","unresponsive_notice"],account:[...Object.keys(ACCOUNT_TITLES),null]};
 const subjects=event==="incoming"||event==="reply"?["IMBC","operator",null]:[null];
 return [...new Set((kinds[event]??[null]).flatMap(kind=>subjects.map(subject=>titleKey({event,kind,subject},role))))];
}
function useNoticeText(role:Role){
 const t=useTranslations("portalNotices"),f=useFormat(),locale=useLocale();
 const title=(n:NoticeFeedItem)=>t(titleKey(n,role));
 const body=(n:NoticeFeedItem):string=>{
  if(n.event==="news")return n.titles?.[locale]??n.titles?.ru??"";
  if(n.event==="incoming"||n.event==="reply"||n.event==="diligence")return n.detail??"";
  if(n.event==="exportReady"||n.event==="subscription")return [n.subject,n.reference].filter(Boolean).join(", ");
  if(n.event==="standard")return n.subject??"";
  if(n.event==="certificate") {
   if(!n.count)return "";
   const text=t("bodies.certificate",{count:n.count,n:f.number(n.count)});
   const deadline=n.reference && /^\d{4}-\d{2}-\d{2}$/.test(n.reference) ? f.dateNumeric(n.reference) : null;
   return deadline ? text+" · "+t("bodies.certificateDate",{date:deadline}) : text;
  }
  if(n.event==="freshness")return t(n.kind==="second_notice"?"bodies.freshnessSecond":n.kind==="unresponsive_notice"?"bodies.freshnessUnresponsive":"bodies.freshness");
  if(n.event==="critical")return t("critical."+(n.kind&&["account.blocked","pull_api.revoked","auth.locked_out","failed"].includes(n.kind)?n.kind.replaceAll(".","_"):"failed"));
  if(n.event==="surveyed"&&role==="manufacturer"){
   const visit=n.reference&&/^\d{4}-\d{2}-\d{2}$/.test(n.reference)?f.dateNumeric(n.reference):null;
   const outcome=n.kind==="yes"?t("bodies.surveyYes"):n.kind==="no"?t("bodies.surveyNo"):"";
   return [outcome,visit].filter(Boolean).join(" · ");
  }
  if(n.event==="surveyed"||n.event==="unlocked"||n.event==="subscriptionPause")return t("bodies."+n.event);
  return "";
 };
 /** `notification-card-meta` оператора: компания и номер запроса или «Выгрузки». */
 const meta=(n:NoticeFeedItem):string=>{
  if(n.event==="incoming"||n.event==="reply"||n.event==="diligence")return [n.subject,n.reference].filter(Boolean).join(", ");
  if(n.event==="exportReady"||n.event==="subscription"||n.event==="subscriptionPause")return t("group.export");
  if(n.event==="news"||n.event==="standard")return "";
  return n.subject??"";
 };
 /** Одна строка описания (`r.detail` прототипа) для ролей без отдельной строки объекта. */
 const copy=(n:NoticeFeedItem)=>{const b=body(n),m=meta(n);return b&&m&&m!==b&&!(n.event==="exportReady"||n.event==="subscription")?b+" · "+m:b||m};
 const full=(at:string)=>f.dateNumeric(at)+", "+f.time(at);
 /** `shortDate` оператора: «Только что», «N мин назад», «Сегодня, 10:25», «Вчера, 10:25», иначе дата и время. */
 const short=(at:string)=>{
  const instant=Date.parse(at),now=Date.now(),day=almatyIsoDate(instant),today=almatyIsoDate(now),minutes=Math.floor((now-instant)/60000);
  if(day===today&&minutes>=0&&minutes<60)return minutes===0?t("justNow"):t("minutesAgo",{count:minutes,minutes:f.number(minutes)});
  if(day===today)return t("today",{time:f.time(at)});
  if(day===almatyIsoDate(now-86400000))return t("yesterday",{time:f.time(at)});
  return full(at);
 };
 /** События, чьи переведённые заголовки содержат текст поиска. */
 const matching=(q:string)=>{const needle=q.trim().toLocaleLowerCase(locale);return needle?noticeEvents.filter(e=>titleKeys(e,role).some(k=>t(k).toLocaleLowerCase(locale).includes(needle))):[]};
 return {title,body,meta,copy,full,short,matching,date:(at:string)=>f.dateNumeric(at),number:f.number};
}
function EmailBadge(){const t=useTranslations("portalNotices");return <span className="notice-email" title={t("emailCopy")}><Icon name="envelope-simple"/>{t("emailBadge")}</span>}

/** P1-12: id уведомлений, уже показанных этой вкладке, по контексту получателя (`scope(me)`). */
const announcedNotices=new Map<string,Set<string>>();
export function NoticeBell({me,open,onToggle,onClose}:{me:Me;open:boolean;onToggle:()=>void;onClose:()=>void}){
 const t=useTranslations("portalNotices"),variant=variantOf(me.user.role),[tab,setTab]=useState<"all"|"unread">("all");
 const feed=useStream(me,{limit:12,offset:0,unread:tab==="unread"},true),actions=useNoticeActions(me),text=useNoticeText(me.user.role),panel=useRef<HTMLElement>(null),loc=useLocation(),navigate=useNavigate();
 const data=feed.isError||feed.isPlaceholderData?undefined:feed.data,small=useSmallScreen(),ts=useTranslations("portal.shell"),drawer=useRef<HTMLDialogElement>(null),[settings,setSettings]=useState(false);
 useEffect(()=>{const dialog=drawer.current;if(small&&dialog){if(open&&!dialog.open)dialog.showModal();else if(!open&&dialog.open)dialog.close()}if(open){const p=panel.current;(p?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')??p?.querySelector<HTMLElement>(".mobile-notification-close")??p?.querySelector<HTMLElement>("button,a"))?.focus({preventScroll:true})}},[open,small]);
 // `announced` прототипа: новое непрочитанное событие после первой загрузки — важный тост с «Открыть» в общей стопке
 // (правый нижний угол, как у собственных действий). P1-12: показанные id живут в модуле на вкладку и получателя, так что
 // повторный опрос, смена вкладки колокольчика или перемонтирование оболочки не повторяют и не теряют тост; после
 // перезагрузки первая выдача — только точка отсчёта (в браузере ничего не хранится, apps/web/AGENTS.md).
 const ctx=scope(me);
 useEffect(()=>{if(!data)return;const known=announcedNotices.get(ctx);if(!known){announcedNotices.set(ctx,new Set(data.items.map(n=>n.id)));return}
  for(const n of data.items.filter(n=>!n.read&&!known.has(n.id)).slice(0,3).reverse())toast(text.title(n),{important:true,type:"info",email:n.emailDelivered,open:()=>void actions.mark(n.id,n.destination)});
  for(const n of data.items)known.add(n.id)},[data,ctx,text,actions]);
 const items=(data?.items??[]).slice(0,variant==="manufacturer"?6:12),unread=data?.unread??0;
 const openNotice=(n:NoticeFeedItem)=>void actions.mark(n.id,n.destination).then(ok=>{if(ok)onClose()});
 const tabs=<ReadTabs current={tab} onChange={setTab} bell/>;
 const header=<div className="notification-header"><div className="notification-header-line"><h2 id={small?"mobile-notification-title":undefined} className="notification-title">{t("title")}</h2>
  {variant!=="business"&&<div className="notification-header-actions">
   {variant==="operator"&&<button type="button" className="notification-read-all" disabled={!unread||actions.busy} onClick={()=>void actions.mark().then(ok=>{if(ok)toast(t("allRead"))})}><Icon name="checks"/><span>{t("readAll")}</span></button>}
   <GhostButton icon="gear-six" label={t("settings")} onClick={()=>{onClose();setSettings(true)}}/></div>}
  {small&&<button type="button" className="button button--ghost mobile-notification-close" aria-label={ts("close")} onClick={onClose}><Icon name="x"/></button>}</div>{tabs}</div>;
 const empty=t(tab==="unread"?"noUnread":variant==="business"?"emptyYet":"empty");
 const content=( <section id="notifications-popover" className="notification-popover" hidden={!open} ref={panel} role={small?undefined:"dialog"} aria-label={t("title")} data-business-bell={variant==="business"?"":undefined}>
 {header}
 <div className="notification-list thin-scroll" role="list">{items.map(n=>variant==="manufacturer"
  // renderBell производителя: Email рядом с заголовком. Его `notification-row-time` третьей колонкой в CSS прототипа
  // не описан и переносится крупной строкой; дата стоит в `notification-row-date`, как у остальных ролей.
  ?<div role="listitem" key={n.id}><button type="button" className="notification-row" data-read={String(n.read)} disabled={actions.busy} onClick={()=>openNotice(n)}><span className={n.read?"notification-dot-slot":"notification-dot"} aria-hidden="true"/><span><span className="notification-row-title">{text.title(n)} {n.emailDelivered&&<EmailBadge/>}</span>{text.copy(n)&&<span className="notification-row-sub">{text.copy(n)}</span>}<span className="notification-row-date tabular-nums">{text.date(n.createdAt)}</span></span></button></div>
  :<div role="listitem" key={n.id}><button type="button" className="notification-row" data-read={String(n.read)} disabled={actions.busy} onClick={()=>openNotice(n)}><span className={n.read?"notification-dot-slot":"notification-dot"} aria-hidden="true"/><span><span className="notification-row-title">{text.title(n)}</span>
   {variant==="operator"?<>{text.body(n)&&<span className="notification-row-sub">{text.body(n)}</span>}{text.meta(n)&&<span className="notification-row-context">{text.meta(n)}</span>}</>:text.copy(n)&&<span className="notification-row-sub">{text.copy(n)}</span>}
   <span className="notification-row-date">{variant==="operator"?text.short(n.createdAt):text.date(n.createdAt)} {n.emailDelivered&&<EmailBadge/>}</span></span></button></div>)}
 {!items.length&&<p className="notification-empty" role="status">{feed.isError?t("error"):!data?t("loading"):empty}</p>}</div>
 {actions.failed&&<p role="alert">{t(actions.failed)}</p>}
 <div className="notification-footer">{variant==="operator"
  ?<button type="button" className="section-nav-btn" onClick={()=>{onClose();void navigate("/notifications")}}><span>{t("all")}</span><Icon name="arrow-right"/></button>
  :<Link className={buttonClass()} onClick={onClose} to="/notifications"><span>{t("all")}</span><Icon name="arrow-right"/></Link>}</div></section>);
 return <div id="notifications-anchor" className="notifications-anchor">
 <button id="notification-bell-btn" className="shell-utility-button relative" type="button" aria-label={unread?t("unread",{count:unread}):t("title")} aria-haspopup="dialog" aria-controls="notifications-popover" aria-expanded={open} aria-current={loc.pathname==="/notifications"?"page":undefined} onClick={onToggle}>
 <Icon name="bell"/><span id="notification-count" className={"shell-notification-badge"+(unread?"":" hidden")} aria-hidden="true">{unread}</span></button>
 {small?createPortal(<dialog ref={drawer} className="mobile-notification-drawer" aria-labelledby="mobile-notification-title" onCancel={onClose}
 onClick={e=>{if(e.target===e.currentTarget)onClose()}}>{content}</dialog>,document.body):content}
 {settings&&<SettingsPanel me={me} onClose={()=>setSettings(false)}/>}</div>;
}

export function NoticesPage(){const me=useMe({revalidateSensitiveView:true}),t=useTranslations("portalNotices");
 return me.isError?<ErrorState title={t("error")} onRetry={()=>void me.refetch()}/>:!me.data?<SkeletonCards/>:<Inbox key={scope(me.data)} me={me.data}/>}

const PAGE=100;
type Filters={tab:Tab;q:string;from:string;to:string;sort:NoticeSort};
const DEFAULTS:Filters={tab:"all",q:"",from:"",to:"",sort:"recent"};
function Inbox({me}:{me:Me}){
 const t=useTranslations("portalNotices"),role=me.user.role,variant=variantOf(role),small=useSmallScreen(),[search,setSearch]=useSearchParams(),text=useNoticeText(role);
 const [filters,setFilters]=useState<Filters>(DEFAULTS),[draft,setDraft]=useState<Filters|null>(null),[page,setPage]=useState(1),deferred=useDeferredValue(filters.q);
 const settings=search.get("settings")==="1",closeSettings=()=>setSearch(p=>{p.delete("settings");return p},{replace:true}),openSettings=()=>setSearch(p=>{p.set("settings","1");return p});
 const query:FeedQuery=variant==="operator"?{limit:PAGE,offset:(page-1)*PAGE,events:GROUPS[filters.tab],unread:filters.tab==="unread",from:filters.from||undefined,to:filters.to||undefined,sort:filters.sort,q:deferred,qEvents:text.matching(deferred)}:{limit:PAGE,offset:(page-1)*PAGE,unread:filters.tab==="unread"};
 const feed=useStream(me,query),actions=useNoticeActions(me),data=feed.isError||feed.isPlaceholderData?undefined:feed.data;
 const change=(next:Partial<Filters>)=>{setPage(1);setFilters(f=>({...f,...next}))};
 const selected=!!(filters.q.trim()||filters.from||filters.to||filters.sort!=="recent"||filters.tab!=="all");
 const reset=()=>{setPage(1);setFilters(DEFAULTS);setDraft(d=>d?DEFAULTS:d)};
 const unread=data?.unread??0;
 const actionsBar=variant==="operator"?<><Button label={t("settingsShort")} icon="gear-six" data-mobile-desktop-only="" onClick={openSettings}/><Button primary label={t("markAllRead")} icon="checks" data-mobile-desktop-only="" disabled={!unread||actions.busy} onClick={()=>void actions.mark().then(ok=>{if(ok)toast(t("allRead"))})}/></>
  :variant==="manufacturer"?<Button label={t("settings")} icon="gear-six" data-mobile-desktop-only="" onClick={openSettings}/>
  :<>{!small&&!!unread&&<Button label={t("readAll")} icon="checks" disabled={actions.busy} onClick={()=>void actions.mark()}/>}
   {/* `PortalNotices.page` прототипа: у наблюдателя и директора в шапке только «Прочитать все»; настройки — из колокольчика и «Моего аккаунта» (NOT-*). */}
   {role!=="observer"&&role!=="director"&&<Button label={t("settings")} icon="gear-six" data-mobile-desktop-only="" onClick={openSettings}/>}</>;
 const sortOptions=(["recent","oldest","unread"] as const).map(value=>({value,label:t("sort."+value)}));
 const f=draft??filters,patch=(next:Partial<Filters>)=>draft?setDraft({...draft,...next}):change(next);
 const toolbar=variant==="operator"&&<MobileFilterDrawer scope="notificationsPage" count={Number(!!(filters.from||filters.to))+Number(filters.sort!=="recent")} desktopPanelClass="filter-panel notification-toolbar"
  search={<SearchInput value={filters.q} placeholder={t("search")} onChange={q=>change({q})}/>}
  onOpen={()=>setDraft({...filters})} onApply={()=>{if(draft)change({...draft,q:filters.q});setDraft(null)}} onCancel={()=>setDraft(null)} onReset={reset}>
  {searchField=><>{searchField}<PeriodFilter scope="notificationsPage" value={{from:f.from,to:f.to}} onChange={p=>patch(p)}/>
   <Choice id="notifications-sort" value={f.sort} options={sortOptions} label={f.sort==="recent"?t("sort.label"):t("sort."+f.sort)} iconSvg={<SortGlyph direction={f.sort==="oldest"?"asc":"desc"} size={14}/>} onChange={v=>{const s=sortOptions.find(o=>o.value===v)?.value;if(s)patch({sort:s})}}/>
   <InlineReset scope="notificationsPage" active={selected} onReset={reset}/></>}
 </MobileFilterDrawer>;
 const empty=variant==="operator"
  ?<div className="imbc-card"><EmptyState icon="bell" title={t(filters.tab==="unread"&&!unread?"noUnread":"notFound")} subtitle={selected&&unread?t("changeFilters"):""} action={selected?<ResetButton scope="notificationsPage" onReset={reset}/>:undefined}/></div>
  :variant==="manufacturer"?<div className="imbc-card"><EmptyState icon="bell" title={t("empty")}/></div>:<EmptyState icon="tray" title={t("emptyYet")}/>;
 return <section className={variant==="manufacturer"?"notification-page space-y-5":"notification-page space-y-4"} data-screen={variant==="operator"?"NOTIFICATIONS":variant==="manufacturer"?"MFR-04":code[role]+"-notifications"}>
 <PortalPageTitle title={t("title")} subtitle={variant==="business"?undefined:t("subtitle."+variant)} actions={actionsBar}/>
 {variant==="operator"&&<div className="notification-page-controls"><TabsBar current={filters.tab} onChange={tab=>change({tab})}/><p className="notification-unread-total" role="status">{t("unreadTotal")} <strong>{text.number(unread)}</strong></p></div>}
 {variant!=="operator" && <ReadTabs current={filters.tab==="unread"?"unread":"all"} onChange={tab=>change({tab})}/>}
 {toolbar}
 {actions.failed&&<p role="alert">{t(actions.failed)}</p>}
 {!data?(feed.isError?<ErrorState title={t("error")} onRetry={()=>void feed.refetch()}/>:<SkeletonCards/>):
 <><div className="notification-page-list" data-cabinet-result="personal-notices">{data.items.map(n=><NoticeCard key={n.id} n={n} variant={variant} text={text} busy={actions.busy} onOpen={()=>void actions.mark(n.id,n.destination)} onToggle={()=>void actions.toggle(n.id,!n.read)}/>)}{!data.items.length&&empty}</div>
 {data.total>PAGE&&<Pagination scope="notificationsPage" page={page} pageSize={PAGE} total={data.total} onPage={setPage}/>}</>}
 {settings&&<SettingsPanel me={me} onClose={closeSettings}/>}
 </section>
}
function ReadTabs({current,onChange,bell=false}:{current:"all"|"unread";onChange:(v:"all"|"unread")=>void;bell?:boolean}){
 const t=useTranslations("portalNotices");
 return <Tabs className={bell?"notification-tabs":undefined} scope={t("listLabel")} current={current} items={[["all",t("tabs.all")],["unread",t("tabs.unread")]]} onChange={v=>onChange(v==="unread"?"unread":"all")}/>;
}
function TabsBar({current,onChange}:{current:Tab;onChange:(t:Tab)=>void}){
 const t=useTranslations("portalNotices"),list=useRef<HTMLDivElement>(null);
 return <div className="final-tabs" role="tablist" aria-label={t("listLabel")} ref={list} onKeyDown={e=>{const i=TABS.indexOf(current),n=e.key==="ArrowRight"?(i+1)%TABS.length:e.key==="ArrowLeft"?(i+TABS.length-1)%TABS.length:e.key==="Home"?0:e.key==="End"?TABS.length-1:-1;if(n<0)return;e.preventDefault();onChange(TABS[n]!);list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[n]?.focus()}}>
 {TABS.map(v=><button key={v} type="button" role="tab" data-final-tab="" aria-selected={v===current} tabIndex={v===current?0:-1} onClick={()=>onChange(v)}>{t("tabs."+v)}</button>)}</div>
}
function NoticeCard({n,variant,text,busy,onOpen,onToggle}:{n:NoticeFeedItem;variant:Variant;text:ReturnType<typeof useNoticeText>;busy:boolean;onOpen:()=>void;onToggle:()=>void}){
 const t=useTranslations("portalNotices"),body=variant==="operator"?text.body(n):text.copy(n),meta=variant==="operator"?text.meta(n):"";
 // Значок прочитанности: у оператора открытый конверт у прочитанного, у производителя — наоборот (как в прототипе).
 const icon=variant==="operator"?(n.read?"envelope-open":"envelope-simple"):(n.read?"envelope-simple":"envelope-open");
 return <article className="notification-card" data-read={String(n.read)} data-notification-id={n.id}><span aria-hidden="true" className={n.read?"notification-dot-slot":"notification-dot"}/>
 <div className="min-w-0"><div className="notification-card-heading"><h2>{text.title(n)}</h2>{n.emailDelivered&&<EmailBadge/>}{variant!=="business"&&<Badge label={t(n.read?"badgeRead":"badgeNew")} tone={n.read?"neutral":"info"}/>}</div>
 {body&&<p className="notification-card-copy">{body}</p>}{meta&&<p className="notification-card-meta">{meta}</p>}</div>
 <div className="notification-card-tools"><time className="notification-card-time" dateTime={n.createdAt}>{variant==="operator"?text.full(n.createdAt):text.date(n.createdAt)}</time>
 <Button small disabled={busy} label={t("open")} icon="arrow-right" onClick={onOpen}/>
 {variant!=="business"&&<GhostButton icon={icon} label={t(n.read?"markUnread":"markRead")} disabled={busy} onClick={onToggle}/>}</div></article>;
}

/**
 * Панель `notification-settings` прототипа: сетка «событие × В портале / Email», сохранение одной кнопкой. У оператора
 * сверху — карточка «Дайджест новостей» (только на платформе, предварительно — решение владельца 30.11.2026); с кнопки
 * дайджеста на странице новостей панель открывается с фокусом на ней.
 */
export function SettingsPanel({me,onClose,focusDigest=false}:{me:Me;onClose:()=>void;focusDigest?:boolean}){
 const t=useTranslations("portalNotices"),{read,busy:savingEvents,error:eventsError,save}=useSettings(me),role=me.user.role,[draft,setDraft]=useState<Record<string,{inApp:boolean;email:boolean}>>({});
 const digest=useDigestDraft(me.user.id),saveDigest=useSaveDigest(me.user.id),[digestState,setDigestState]=useState<"idle"|"busy"|"changed"|"failed">("idle");
 const withDigest=role==="operator"&&!!can(role,"news.read"),busy=savingEvents||digestState==="busy";
 const error=eventsError??(digestState==="changed"?"changed":digestState==="failed"?"failed":null);
 const items=read.data?.items??[],withEmail=role==="operator"||role==="manufacturer";
 const value=(c:NoticeCategory,k:"inApp"|"email")=>draft[c]?.[k]??items.find(p=>p.category===c)?.[k]??true;
 const label=(c:NoticeCategory)=>role==="operator"?t("labels.operator."+c):t("categories."+c);
 const changes=items.filter(p=>draft[p.category]&&(draft[p.category]!.inApp!==p.inApp||draft[p.category]!.email!==p.email)).map(p=>({category:p.category,version:p.version,...draft[p.category]!}));
 const flip=(c:NoticeCategory,k:"inApp"|"email")=>setDraft(d=>({...d,[c]:{inApp:value(c,"inApp"),email:value(c,"email"),[k]:!value(c,k)}}));
 const submit=async()=>{if(!changes.length&&!digest.changed){onClose();return}
  if(digest.changed&&digest.read.data&&digest.value){setDigestState("busy");const r=await saveDigest(digest.read.data,digest.value);setDigestState(r==="saved"?"idle":r);if(r!=="saved"){if(r==="changed")digest.reset();return}digest.reset()}
  if(!changes.length||await save(changes)){setDraft({});onClose();toast(t("panel.saved"))}};
 const toggle=(c:NoticeCategory,k:"inApp"|"email")=><button type="button" className="notification-setting-toggle" role="switch" aria-checked={value(c,k)} disabled={busy} aria-label={t(k)+" · "+label(c)} onClick={()=>flip(c,k)}><span className="notification-switch-track" aria-hidden="true"><span className="notification-switch-thumb"/></span></button>;
 const footer=<><Button label={t(role==="operator"?"panel.cancel":"panel.close")} data-fa="close-panel"/><Button primary label={t(role==="operator"?"panel.save":"panel.saveShort")} disabled={busy||!read.data} onClick={()=>void submit()}/></>;
 return <Panel open title={t("settings")} kind="notification-settings" icon="bell-ringing" dirty={changes.length>0||digest.changed} onClose={onClose} footer={footer}>
 {read.isError?<ErrorState title={t("error")} onRetry={()=>void read.refetch()}/>:!read.data||(withDigest&&!digest.value&&!digest.read.isError)?<SkeletonCards cards={1}/>:
 <div className="notification-settings-content">{withDigest&&digest.value&&<DigestCard value={digest.value} busy={busy} focus={focusDigest} onChange={next=>{setDigestState("idle");digest.setDraft(next)}}/>}
 <section className="notification-events-block" aria-labelledby="notification-events-label"><h3 id="notification-events-label">{t("panel.events")}</h3>
 <p className="notification-events-description">{t(role==="manufacturer"?"panel.preferenceHint":"panel.eventsHint")}</p>
 {error&&<p role="alert" className="text-xs text-red-700">{t(error==="changed"?"changed":"error")}</p>}
 <div className="notification-event-list"><div className="notification-event-columns"><span aria-hidden="true"/><span id="notification-channel-inApp" title={t("panel.inAppHint")}>{t("panel.inApp")}</span>{withEmail&&<span id="notification-channel-email">{t("panel.email")}</span>}</div>
 {items.map(p=><div key={p.category} className="notification-event-row" data-notification-event={p.category}><span className="notification-event-label">{label(p.category)}</span>
  <div className="notification-event-channel" data-notification-channel="inApp"><span className="notification-channel-mobile" aria-hidden="true">{t("panel.inApp")}</span>{toggle(p.category,"inApp")}</div>
  {withEmail&&<div className="notification-event-channel" data-notification-channel="email"><span className="notification-channel-mobile" aria-hidden="true">{t("panel.email")}</span>{p.emailConfigurable?toggle(p.category,"email"):<span className="text-xs text-slate-500" title={t("panel.alwaysHint")}>{t("panel.always")}</span>}</div>}
 </div>)}</div></section></div>}
 </Panel>;
}
