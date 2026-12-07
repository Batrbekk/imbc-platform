import { ownMainInformationSchema } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { api, ApiError } from "@/lib/api";
import { Button } from "@/portal/ui/button";
import { FormGrid } from "@/portal/ui/form-grid";
import { useProfileChoices, requiredErrors } from "./form-data";
import { ProfileChoiceField, ProfileTextField } from "./form-fields";
import { isOwnProfileScopeCurrent, useOwnProfileScope } from "./scope";
import type { SectionFieldErrors } from "./section-draft";

type Site = { identityId:string; city:string|null; address:string|null; regionId:string|null };

/** MAN-11/23: the explicit Add inside the product form saves a real site, without submitting the product. */
export function ProductInlineSite({onAdded, disabled, triggerId}:{onAdded:(site:Site)=>void; disabled:boolean;triggerId:string}) {
  const t=useTranslations("profileProducts"), v=useTranslations("profileView"), e=useTranslations("profileEditor");
  const scope=useOwnProfileScope("sections","main_information"), cache=useQueryClient();
  const [open,setOpen]=useState(false), [region,setRegion]=useState<string|null>(null), [address,setAddress]=useState("");
  const [busy,setBusy]=useState(false), [errors,setErrors]=useState<SectionFieldErrors>({}), [failure,setFailure]=useState(false);
  const alive=useRef(true), inFlight=useRef(false);
  const regions=useProfileChoices("region",[],open&&!disabled);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  function focus(id:string){requestAnimationFrame(()=>document.getElementById(id)?.focus());}
  async function add(){
    if(!scope.allowed || disabled || inFlight.current) return;
    const invalid=requiredErrors("inlineSite",[["regionId",region,"site_region_required"],["address",address,"site_location_required"]]);
    setErrors(invalid); if(Object.keys(invalid).length) {
      requestAnimationFrame(()=>document.getElementById("mfr-inline-site")?.querySelector<HTMLElement>('button[aria-invalid=true],input[aria-invalid=true]')?.focus());return;
    }
    inFlight.current=true;setBusy(true);setFailure(false);
    const endpoint="/v1/profiles/own/sections/main_information";
    try{
      const original=ownMainInformationSchema.parse(await api(endpoint));
      if(!alive.current || !isOwnProfileScopeCurrent(cache,scope.identity))return;
      const fields=original.data.editable, startIds=new Set(fields.sites.map(s=>s.identityId));
      const next=ownMainInformationSchema.parse(await api(endpoint,{method:"PUT",json:{editVersion:original.editVersion,
        data:{...fields,sites:[...fields.sites,{identityId:null,regionId:region,address:address.trim(),city:null}]}}}));
      if(!isOwnProfileScopeCurrent(cache,scope.identity))return;
      cache.setQueryData(scope.queryKey,next);
      void cache.invalidateQueries({queryKey:["profile","sections"],refetchType:"none"});
      const added=next.data.editable.sites.find(s=>s.identityId && !startIds.has(s.identityId));
      if(!added?.identityId)throw new Error("New site missing");
      if(alive.current){onAdded({...added,identityId:added.identityId});setOpen(false);setAddress("");setRegion(null);focus(triggerId);}
    } catch(err){
      if(alive.current){const problem=err instanceof ApiError && err.fieldErrors.find(f=>f.path.startsWith("sites."));
        if(problem)setErrors({["inlineSite."+problem.path.split(".").at(-1)]:problem.code});
        else setFailure(true);}
    }finally{inFlight.current=false;if(alive.current)setBusy(false);}
  }
  if(disabled)return null;
  return <>
    <Button small icon="plus" data-fa="manufacturer-inline-site" aria-expanded={open} aria-controls="mfr-inline-site" label={t("inlineAdd")} onClick={()=>{setFailure(false);setOpen(!open);}} disabled={busy}/>
    {open && <div id="mfr-inline-site"><h4>{t("newSite")}</h4><FormGrid cols={2}>
      <ProfileChoiceField path="inlineSite.regionId" label={v("region")} value={region} choices={regions.choices} required search
        errors={errors} disabled={busy||regions.isPending||regions.isError} onChange={setRegion}/>
      <ProfileTextField path="inlineSite.address" label={v("siteAddress")} required value={address} disabled={busy} errors={errors} onChange={setAddress}/>
    </FormGrid>
    {regions.isError && <Button small label={e("retry")} onClick={()=>void regions.refetch()}/>}
    {failure && <p role="alert">{t("siteSaveError")}</p>}
    <Button small label={t("inlineConfirm")} onClick={()=>void add()} disabled={busy}/></div>}
  </>;
}
