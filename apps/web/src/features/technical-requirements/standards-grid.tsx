import type {ManufacturerTechnicalRequirementsPage,TechnicalRequirementsKind} from "@imbc/contracts";
import {useEffect,useState,type ReactNode} from "react";
import {createPortal} from "react-dom";
import {useSearchParams} from "react-router";
import {toast} from "@/portal/ui/toast-store";
import {useTranslations} from "use-intl";
import {useFormat} from "@/i18n/format";
import {DataTable} from "@/portal/ui/data-table";
import {RowMenu} from "@/portal/ui/row-menu";
import {RowMenuButton} from "@/portal/ui/row-menu-button";
import {Badge} from "@/portal/ui/badge";
import {Button} from "@/portal/ui/button";
import {EmptyState} from "@/portal/ui/empty-state";
import {Filter} from "@/portal/ui/filter";
import {ResetButton} from "@/portal/ui/filter-chips";
import {Icon} from "@/portal/ui/icon";
import {useSmallScreen} from "@/portal/ui/use-small-screen";
type Group=ManufacturerTechnicalRequirementsPage['groups'][number];type Product=Group['products'][number];type Doc=Product['files'][number];
const kinds:TechnicalRequirementsKind[]=["str","ktre"];
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export function StandardsGrid({groups,reader,hasNext,loading,more,renderViewer,expertWorkspace=false,replace,filterHost}:{filterHost?:HTMLDivElement|null;expertWorkspace?:boolean;replace?:(p:Product,k:TechnicalRequirementsKind)=>void;groups:Group[];reader:string;hasNext:boolean;loading:boolean;more:()=>Promise<unknown>;renderViewer:(p:Product,d:Doc,close:()=>void)=>ReactNode}){
 const t=useTranslations("portalStandards"),ui=useTranslations("portal.ui"),old=useTranslations("technicalRequirements"),small=useSmallScreen(),[params,setParams]=useSearchParams(),
 [loadIndex,I]=useState(false),[view,V]=useState<{product:string;doc:string}|null>(null);
 const format=useFormat(), sme=useTranslations("expertPublication"), nda=useTranslations("manufacturerNda");
 const selected=[...new Set(params.getAll("groupId").filter(v=>uuid.test(v)))],wantsIndex=loadIndex||selected.length>0;
 useEffect(()=>{if(wantsIndex&&hasNext&&!loading)void more()},[wantsIndex,hasNext,loading,more]);
 const set=(items:string[])=>setParams(prev=>{const n=new URLSearchParams(prev);n.delete("groupId");for(const id of items)n.append("groupId",id);return n});
 const file=(p:Product,k:TechnicalRequirementsKind)=>p.files.find(f=>f.kind===k);
 const open=(p:Product,d:Doc)=>V({product:p.id,doc:d.id});
 const status=(p:Product,k:TechnicalRequirementsKind)=>{const doc=file(p,k);if(expertWorkspace) return doc?<div className="cell-lines"><button type="button" className="text-link" aria-label={old("openDocument",{type:old(k),product:p.label})} onClick={()=>open(p,doc)}>{doc.publication?.filename??t("openFile",{kind:old(k)})}</button><div className="text-xs text-muted-foreground">{doc.publication?sme("verified",{date:format.date(doc.publication.uploadedAt)}):t("published")}</div></div>:<Badge tone="neutral" label={sme("missing")}/>;return doc?<button type="button" className="cursor-pointer standard-open" aria-label={old("openDocument",{type:old(k),product:p.label})} onClick={()=>open(p,doc)}><Badge tone="success" label={t("published")}/></button>:<span className="text-sm text-slate-500">{t("noFile")}</span>};
 // SME-06, меню строки прототипа (sme.js `sme-standard-menu`): по каждому виду «Открыть STR», если документ есть, и
 // «Загрузить / заменить STR» на компьютере — окно прямо во вкладке, без перехода на отдельную страницу.
 const expertItems=(p:Product)=>kinds.flatMap(k=>{const doc=file(p,k);return [...(doc?[{id:"sme-standard-"+k,label:t("openFile",{kind:old(k)}),icon:"eye",onSelect:()=>open(p,doc)}]:[]),...(!small&&replace?[{id:"sme-upload-"+k,label:sme("replace",{kind:old(k)}),icon:"upload-simple",onSelect:()=>replace(p,k)}]:[])]});
 const menu=(p:Product)=>expertWorkspace?(expertItems(p).length?<RowMenu name={p.label} fa="sme-standard-menu" fv={p.id} items={expertItems(p)}/>:<RowMenuButton name={p.label} data-fa="sme-standard-menu" data-fv={p.id} expanded={false} onClick={()=>toast(sme("missing"),{type:"error"})}/>):<RowMenu name={p.label} fa="mfr-standard-menu" fv={p.id} items={kinds.map(k=>({id:"mfr-standard-open",label:t("openFile",{kind:old(k)}),icon:"file-pdf",disabledReason:file(p,k)?undefined:t("noFile"),onSelect:()=>{const doc=file(p,k);if(doc)open(p,doc)}}))}/>;
 const visible=groups.filter(g=>!selected.length||selected.includes(g.id)),product=view&&visible.flatMap(g=>g.products).find(p=>p.id===view.product),doc=product&&product.files.find(d=>d.id===view?.doc);
 const filters=<><div className="mfr-dev-standards-filter" onFocusCapture={()=>I(true)} onClickCapture={()=>I(true)}><Filter id="mfr-standards-group" label={t("group")} options={groups.map(g=>({value:g.id,label:g.label}))} value={selected} onChange={v=>set(v.map(String))}/>
 {!!selected.length&&<ResetButton scope="mfr-standards" label={t("reset")} onReset={()=>set([])}/>}</div>
 {!!selected.length&&<div className="mfr-dev-chips">{selected.map(id=><button key={id} type="button" className="selected-chip" aria-label={t("remove",{name:groups.find(g=>g.id===id)?.label??t("group")})} onClick={()=>set(selected.filter(v=>v!==id))}>{groups.find(g=>g.id===id)?.label??t("group")} <Icon name="x"/></button>)}</div>}</>;
 return <div className="space-y-4" data-cabinet-result={"technical-requirements-"+reader}>
 {!expertWorkspace && (filterHost === undefined ? <div className="filter-panel">{filters}</div> : filterHost && createPortal(filters, filterHost))}
 {!visible.length&&(!hasNext||!wantsIndex)&&(reader==="manufacturer"&&!selected.length
  // MFR-STANDARDS: STR ещё не опубликованы экспертом — пустое состояние прототипа в карточке группы.
  ?<section className="imbc-card mfr-dev-table-card"><EmptyState icon="clipboard-text" title={nda("standardsEmpty")} subtitle={nda("standardsEmptyText")}/></section>
  :<EmptyState icon="clipboard-text" title={old("emptyCatalog")}/>)}
 {visible.map(g=><section key={g.id} className={expertWorkspace?"imbc-card sme-block":"imbc-card mfr-dev-table-card"}><header className={expertWorkspace?undefined:"mfr-dev-table-head"}><h2 className="section-title">{/* P1-№10: у названия «Группа D» второго «Группа» нет. */expertWorkspace&&!g.label.toLocaleLowerCase().startsWith(t("group").toLocaleLowerCase())?t("group")+" "+g.label:g.label}</h2></header>{small?<ul className="mobile-card-list mfr-dev-cards">{g.products.map(p=><li key={p.id} className="mobile-row-card card"><header className="mobile-card-header"><h3 className="mobile-card-heading">{p.label}</h3>{menu(p)}</header><dl className="mobile-card-fields">{kinds.map(k=><div key={k} className="mobile-card-field"><dt className="mobile-card-label">{old(k)}</dt><dd className="mobile-card-value">{status(p,k)}</dd></div>)}</dl></li>)}</ul>:
 <DataTable rows={g.products} columns={[{id:"product",header:t("product"),cell:p=>p.label},...kinds.map(k=>({id:k,header:old(k),cell:(p:Product)=>status(p,k)})),{id:"actions",className:"row-actions-cell text-right",header:ui("rowActions.heading"),cell:menu}]} rowKey={p=>p.id} columnWidths={expertWorkspace?[33,28,28,11]:[45,21,21,13]} empty={<EmptyState icon="clipboard-text" title={old("emptyCatalog")}/>}/>}</section>)}
 {hasNext&&<Button disabled={loading} label={old(loading?"loading":"loadMore")} onClick={()=>void more()}/>}
 {product&&doc&&renderViewer(product,doc,()=>V(null))}</div>
}
