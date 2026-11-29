import {adminRuntimeSettings,adminFileFormats,CATALOG_DOWNLOAD_CONTEXT_HEADER,type AdminRuntimeSettings} from '@imbc/contracts';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';
import {useTranslations} from 'use-intl';
import {api,ApiError} from '@/lib/api';
import {catalogSessionProof,readCatalog,type CatalogAuthority} from '@/features/catalog-downloads/session-proof';
import {useLiveRefresh,WORKFLOW_REFRESH_MS} from '@/lib/live-refresh';
import {useSmallScreen} from '@/portal/ui/use-small-screen';
import {ErrorState} from '@/portal/ui/error-state';
import {Button} from '@/portal/ui/button';
import {Field,inputClass} from '@/portal/ui/field';
export function PortalSettings({authority}:{authority:CatalogAuthority}){
 const client=useQueryClient(),ui=useTranslations('common'),small=useSmallScreen();
 const q=useQuery({queryKey:['catalog',authority.identity,authority.proof,'admin-settings'],gcTime:0,queryFn:async({signal})=>adminRuntimeSettings.parse(await readCatalog(client,authority,'/v1/admin/portal/settings',signal))});
 useLiveRefresh(true,WORKFLOW_REFRESH_MS,async()=>{await q.refetch({cancelRefetch:false,throwOnError:true});});
 if(q.isError)return <ErrorState onRetry={()=>void q.refetch()}/>;if(!q.isSuccess)return <p role="status">{ui('loading')}</p>;
 return <Edit key={String(small)} authority={authority} current={q.data} small={small} refresh={()=>q.refetch()}/>;
}
function Edit({authority,current,small,refresh}:{authority:CatalogAuthority;current:AdminRuntimeSettings;small:boolean;refresh:()=>Promise<unknown>}){
 const client=useQueryClient(),t=useTranslations('adminSystem'),ui=useTranslations('adminRegistry'),[draft,setDraft]=useState(current),[dirty,setDirty]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const shown=dirty?draft:current;const update=(value:Partial<AdminRuntimeSettings>)=>{setDraft({...shown,...value});setDirty(true);setNotice('');};
 async function save(){
  if(small||busy||window.matchMedia('(max-width: 768px)').matches)return;
  if(!dirty||!adminRuntimeSettings.safeParse(draft).success){setError(t('invalid'));return;}
  const proof=catalogSessionProof(client,authority.identity,authority.proof);if(!proof)return;setError('');setBusy(true);
  try{const result=adminRuntimeSettings.parse(await api('/v1/admin/portal/settings',{method:'PUT',headers:{[CATALOG_DOWNLOAD_CONTEXT_HEADER]:authority.identity},json:draft}));
   if(!proof.current())return;if(result.version!==draft.version+1)throw new Error('Unexpected settings revision');await refresh();setDirty(false);setNotice(t('saved'));
  }catch(e){if(!proof.current())return;if(e instanceof ApiError&&e.status===409){setError(ui('conflict'));await refresh();}else setError(ui('failed'));}finally{setBusy(false);}
 }
 return <><form id="admin-settings-form" className="admin-settings" noValidate onSubmit={e=>{e.preventDefault();void save();}}>
 <section className="imbc-card admin-section"><header className="admin-card-title"><h2 className="section-title">{t('freshness')}</h2></header><div className="admin-form"><p>{t('quarterRule')}</p><p>{t('sevenDayRule')}</p></div></section>
 <section className="imbc-card admin-section"><header className="admin-card-title"><h2 className="section-title">{t('files')}</h2></header><div className="admin-form"><Field id="admin-size" label={t('maxFileMb')}><input id="admin-size" className={inputClass} type="number" min="1" max="25" value={shown.maxFileMb||''} readOnly={small} onChange={e=>update({maxFileMb:Number(e.target.value)})}/></Field>
 <fieldset><legend>{t('formats')}</legend><div className="admin-format-options">{adminFileFormats.map(f=><label key={f} className="admin-check"><input type="checkbox" checked={shown.formats.includes(f)} disabled={small} onChange={()=>update({formats:shown.formats.includes(f)?shown.formats.filter(v=>v!==f):[...shown.formats,f]})}/>{f}</label>)}</div></fieldset><p>{t('protected')}</p></div></section>
 <section className="imbc-card admin-section"><header className="admin-card-title"><h2 className="section-title">{t('security')}</h2></header><div className="admin-form"><Field id="admin-idle" label={t('sessionMinutes')}><input id="admin-idle" type="number" min="5" max="30" className={inputClass} value={shown.idleMinutes||''} readOnly={small} onChange={e=>update({idleMinutes:Number(e.target.value)})}/></Field><p>{t('hardSession')}</p><p>{t('identityPolicy')}</p></div></section>
 </form>{dirty&&draft.version!==current.version&&<p role="alert">{ui('conflict')} <Button label={t('reload')} onClick={()=>{setDirty(false);setError('');}}/></p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 {!small&&<Button primary form="admin-settings-form" type="submit" disabled={busy||!dirty||draft.version!==current.version} label={t('save')}/>}</>;
}
