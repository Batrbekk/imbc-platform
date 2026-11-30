import { editOrganizationSchema, organizationDetailSchema, type AdminOrganization, type OrganizationDetail } from "@imbc/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type RefObject } from "react";
import { useTranslations } from "use-intl";
import { api, ApiError } from "@/lib/api";
import { Button } from "@/portal/ui/button";
import { Field, inputClass } from "@/portal/ui/field";
import { Panel } from "@/portal/ui/panel";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { ADMIN_ACCOUNTS_KEY } from "@/routes/app/admin-actions";

export function OrganizationDetailButton({org,accountId,titleRef}:{org:AdminOrganization;accountId:string;titleRef:RefObject<HTMLButtonElement|null>}) {
  const [opened,setOpened]=useState(false);
  return <><button type="button" ref={titleRef} data-slot="card-title" className="text-link text-left font-heading text-base leading-snug font-medium wrap-anywhere" data-fa="admin-org-detail" data-fv={org.id}
    onClick={()=>setOpened(true)}>{org.name}</button>
    {opened && <OrganizationPanel org={org} accountId={accountId} close={()=>setOpened(false)} />}</>;
}

function OrganizationPanel({org,accountId,close}:{org:AdminOrganization;accountId:string;close:()=>void}) {
  const t=useTranslations("adminOrganizationDetail"), a=useTranslations("adminAccounts"), small=useSmallScreen();
  const cache=useQueryClient(), key=["admin","organization",accountId,org.id] as const;
  const uri="/v1/admin/organizations/"+org.id;
  const detail=useQuery({queryKey:key,gcTime:0,retry:false,queryFn:async({signal})=>organizationDetailSchema.parse(await api<unknown>(uri,{signal}))});
  const [base,edit]=useState<OrganizationDetail|null>(null),[name,setName]=useState(""),[note,setNote]=useState("");
  const [message,tell]=useState<"saved"|"invalid"|"changed"|"duplicate"|"managed"|"unavailable"|null>(null);
  const writing=!!base && !small && detail.isSuccess && detail.data.canEdit;
  const commit=useMutation({mutationFn:async()=> {
    if(!base) throw Error("no_current_edit");
    const change=editOrganizationSchema.parse({name,note,expected:{name:base.name,note:base.note}});
    return organizationDetailSchema.parse(await api<unknown>(uri,{method:"PUT",json:change}));
  },onSuccess:updated=>{cache.setQueryData(key,updated);void cache.invalidateQueries({queryKey:ADMIN_ACCOUNTS_KEY});edit(null);tell("saved");},
  onError:err=>{const code=err instanceof ApiError?err.code:"";
    tell(code==="organization_changed"?"changed":code==="organization_exists"?"duplicate":code==="organization_identity_managed"?"managed":"unavailable");
    if(code==="organization_changed"){edit(null);void detail.refetch();}
  }});
  const begin=(d:OrganizationDetail)=>{edit(d);setName(d.name);setNote(d.note);tell(null);};
  const send=()=>{if(!base || commit.isPending) return;
    if(!editOrganizationSchema.safeParse({name,note,expected:{name:base.name,note:base.note}}).success){tell("invalid");return;}
    commit.mutate();};
  return <Panel open kind="admin-organization" icon="buildings" title={writing?t("edit"):detail.data?.name??org.name}
    dirty={writing && (base!.name!==name || base!.note!==note)} onClose={()=>{if(!commit.isPending)close();}}
    footer={writing?<><Button label={t("cancel")} disabled={commit.isPending} onClick={()=>{edit(null);tell(null);}}/>
      <Button primary label={t("save")} disabled={commit.isPending} onClick={send}/></>:<><Button label={t("close")} onClick={close}/>
      {!small && detail.isSuccess && detail.data.canEdit && <Button primary label={t("edit")} icon="pencil-simple" onClick={()=>begin(detail.data)} />}</>}>
    {message && <p role={message==="saved"?"status":"alert"}>{t(message)}</p>}
    {detail.isPending?<p role="status">{t("loading")}</p>:detail.isError?<div role="alert">{t("unavailable")} <Button label={t("retry")} onClick={()=>void detail.refetch()}/></div>:
      writing?<form id="admin-org-form" className="admin-form" onSubmit={e=>{e.preventDefault();send();}}>
        <Field label={t("name")} id="admin-org-name" hint={base!.canRename?undefined:t("fixedName")}><input id="admin-org-name" className={inputClass} value={name} required minLength={2} maxLength={300} readOnly={!base!.canRename} onChange={e=>setName(e.target.value)}/></Field>
        <Field label={t("note")} id="admin-org-note"><input id="admin-org-note" className={inputClass} maxLength={500} value={note} onChange={e=>setNote(e.target.value)}/></Field>
      </form>:<dl className="admin-form" data-cabinet-result="admin-organization-detail">
        {[[t("type"),a("typeValue."+detail.data.type)],[t("major"),detail.data.isMajorOperator?t("yes"):t("no")],[t("members"),String(detail.data.members)],[t("note"),detail.data.note||"—"]].map(([label,value])=><div className="profile-property" key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
  </Panel>;
}
