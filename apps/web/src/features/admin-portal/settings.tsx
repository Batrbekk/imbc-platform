import {adminRuntimeSettings,adminFileFormats,CATALOG_DOWNLOAD_CONTEXT_HEADER,imbcMailboxSchema,type AdminAccounts,type AdminRuntimeSettings,type ImbcMailboxResult} from '@imbc/contracts';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';
import {useTranslations} from 'use-intl';
import {api,ApiError} from '@/lib/api';
import {catalogSessionProof,readCatalog,type CatalogAuthority} from '@/features/catalog-downloads/session-proof';
import {useLiveRefresh,WORKFLOW_REFRESH_MS} from '@/lib/live-refresh';
import {useSmallScreen} from '@/portal/ui/use-small-screen';
import {ErrorState} from '@/portal/ui/error-state';
import {Button} from '@/portal/ui/button';
import {Field,inputClass} from '@/portal/ui/field';
import {Property} from '@/portal/ui/property';
import {ADMIN_ACCOUNTS_KEY,useProblemMessage} from '@/routes/app/admin-actions';
import {blurOnWheel} from '@/portal/ui/form-grid-class';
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
 const req=(label:string)=>label+' *';
 return <><form id="admin-settings-form" className="admin-settings" noValidate onSubmit={e=>{e.preventDefault();void save();}}>
 {/* Сроки актуальности не настраиваются (решение владельца 30.11.2026, UPD-01, UPD-03, UPD-04, NOT-31): в прототипе это поля,
 здесь — правило; 7 дней на подтверждение считает сервер (`quarterly_complete`, 0038), поля в настройках нет. */}
 <section className="imbc-card admin-section"><header className="admin-card-title"><h2 className="section-title">{t('freshness')}</h2></header><div className="admin-form"><Property label={t('freshnessTerm')}>{t('quarterValue')}</Property><Property label={t('answerTerm')}>{t('answerValue')}</Property><p className="admin-secondary">{t('freshnessFixed')}</p></div></section>
 <section className="imbc-card admin-section"><header className="admin-card-title"><h2 className="section-title">{t('files')}</h2></header><div className="admin-form"><Field id="admin-size" label={req(t('maxFileMb'))}><input id="admin-size" className={inputClass} type="number" onWheel={blurOnWheel} min="1" max="25" required value={shown.maxFileMb||''} readOnly={small} onChange={e=>update({maxFileMb:Number(e.target.value)})}/></Field>
 <fieldset><legend>{t('formats')}</legend><div className="admin-format-options">{adminFileFormats.map(f=><label key={f} className="admin-check"><input type="checkbox" checked={shown.formats.includes(f)} disabled={small} onChange={()=>update({formats:shown.formats.includes(f)?shown.formats.filter(v=>v!==f):[...shown.formats,f]})}/>{f}</label>)}</div></fieldset><p className="admin-secondary">{t('protected')}</p></div></section>
 <section className="imbc-card admin-section"><header className="admin-card-title"><h2 className="section-title">{t('security')}</h2></header><div className="admin-form"><Field id="admin-idle" label={req(t('sessionMinutes'))}><input id="admin-idle" type="number" onWheel={blurOnWheel} min="5" max="30" required className={inputClass} value={shown.idleMinutes||''} readOnly={small} onChange={e=>update({idleMinutes:Number(e.target.value)})}/></Field>
 {/* Сложность пароля проверяет служба входа (AUTH-02, delta): отметка показывает действующее правило и не меняется. */}
 <div><label className="admin-check"><input type="checkbox" checked disabled/>{t('passwordComplexity')}</label><p className="admin-secondary">{t('passwordHint')}</p></div><p className="admin-secondary">{t('hardSession')} {t('identityPolicy')}</p></div></section>
 </form>{dirty&&draft.version!==current.version&&<p role="alert">{ui('conflict')} <Button label={t('reload')} onClick={()=>{setDirty(false);setError('');}}/></p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 {!small&&<Button primary form="admin-settings-form" type="submit" disabled={busy||!dirty||draft.version!==current.version} label={t('save')}/>}
 <ImbcMailbox small={small}/></>;
}
/**
 * Ящик IMBC для писем платформы (раздел 8.2, NOT-*): в прототипе места нет, карточка перенесена сюда со старой
 * страницы «Организации и аккаунты». Адрес читается из списка организаций и аккаунтов; пустое поле убирает его.
 */
function ImbcMailbox({small}:{small:boolean}){
 const t=useTranslations('adminAccounts'),s=useTranslations('adminSystem'),problem=useProblemMessage(),cache=useQueryClient();
 const list=useQuery({queryKey:ADMIN_ACCOUNTS_KEY,queryFn:({signal})=>api<AdminAccounts>('/v1/admin/accounts',{signal}),retry:false});
 const current=list.data?.imbcMailbox??'';
 const [value,setValue]=useState<string|null>(null),[invalid,setInvalid]=useState(false),[notice,setNotice]=useState('');
 const shown=value??current,unchanged=shown.trim().toLowerCase()===current.toLowerCase();
 const save=useMutation({mutationFn:(email:string|null)=>api<ImbcMailboxResult>('/v1/admin/imbc-mailbox',{method:'PUT',json:{email}}),
  onSuccess:r=>{setValue(null);setNotice(t(r.imbcMailbox?'mailboxSaved':'mailboxCleared'));void cache.invalidateQueries({queryKey:ADMIN_ACCOUNTS_KEY});}});
 const submit=()=>{if(small||save.isPending)return;const email=shown.trim();const parsed=imbcMailboxSchema.safeParse({email:email===''?null:email});
  if(!parsed.success){setInvalid(true);document.getElementById('admin-imbc-mailbox')?.focus();return;}setNotice('');save.mutate(parsed.data.email);};
 return <section className="imbc-card admin-section admin-mailbox" data-admin-mailbox=""><header className="admin-card-title"><div><h2 className="section-title">{t('imbcMailbox')}</h2><p className="section-subtitle">{t('imbcMailboxHint')}</p></div></header>
 {list.isError?<ErrorState onRetry={()=>void list.refetch()}/>:!list.isSuccess?<p role="status">{s('loadingMailbox')}</p>:
 <form className="admin-form max-w-xl" noValidate onSubmit={e=>{e.preventDefault();submit();}}>
  <Field id="admin-imbc-mailbox" label={t('email')} hint={t('imbcMailboxClearHint')}><input id="admin-imbc-mailbox" type="email" autoComplete="off" maxLength={254} className={inputClass} value={shown} readOnly={small}
   aria-invalid={invalid||undefined} onChange={e=>{setValue(e.target.value);setInvalid(false);setNotice('');save.reset();}}/>{invalid&&<p className="admin-error" role="alert">{t('fieldErrors.email')}</p>}</Field>
  {save.isError&&<p className="admin-error" role="alert">{problem(save.error)}</p>}{notice&&<p role="status">{notice}</p>}
  {!small&&<div><Button type="submit" label={t('save')} disabled={unchanged||save.isPending}/></div>}
 </form>}</section>;
}
