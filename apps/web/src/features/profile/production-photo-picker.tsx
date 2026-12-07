import { productionPhotoCategories, type ProductionPhotoDetail, type ProfileFile } from "@imbc/contracts";
import { useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/portal/ui/button";
import { inputClass } from "@/portal/ui/field";
import { FilePicker } from "@/portal/ui/file-picker";
import { Panel } from "@/portal/ui/panel";
import { ProfileField, ProfileRadioGroup } from "./form-fields";

type Metadata = Pick<ProductionPhotoDetail, "category" | "caption">;
type Props = {
  accept: string;
  busy: boolean;
  failure: string | null;
  submit: (file: File, bind: (stored: ProfileFile) => void) => Promise<void>;
  onAdded: (file: ProfileFile, detail: Metadata) => void;
};

/** MAN-29/32: stage the image locally until the user accepts its title and category. */
export function ProductionPhotoPicker({ accept, busy, failure, submit, onAdded }: Props) {
  const t = useTranslations("profileProduction"), ui = useTranslations("portal.ui"),
    record = useTranslations("manufacturerProfileWorkspace"), view = useTranslations("profileView");
  const id = useId(), sending = useRef(false);
  const [open, setOpen] = useState(false);
  const [caption, setCaption] = useState(""), [category, setCategory] = useState<Metadata["category"]>("inside");
  const [file, setFile] = useState<File | null>(null), [attempted, setAttempted] = useState(false);
  const close = () => { setOpen(false); setFile(null); setCaption(""); setCategory("inside"); setAttempted(false); };
  const save = async () => {
    if (!file || !caption.trim() || busy || sending.current) return;
    sending.current = true; setAttempted(true);
    try {
      await submit(file, stored => { onAdded(stored, { caption: caption.trim(), category }); close(); });
    } finally { sending.current = false; }
  };
  return <>
    <Button small icon="plus" label={t("addPhoto")} onClick={() => setOpen(true)} />
    <Panel open={open} simple icon="image" title={t("newPhoto")} dirty={!busy && (!!file || !!caption || category !== "inside")}
      onClose={() => { if (!sending.current) close(); }} footer={<>
        <Button label={ui("cancel")} disabled={busy} data-fa="panel-close" />
        <Button primary label={record("rowApply")} disabled={busy || !file || !caption.trim()} onClick={() => void save()} />
      </>}>
      <div className="space-y-4">
        <ProfileField id={id+"-caption"} label={t("photoTitle")} required>
          <input id={id+"-caption"} className={inputClass} required maxLength={200} disabled={busy}
            value={caption} onChange={e=>setCaption(e.target.value)} />
        </ProfileField>
        <ProfileRadioGroup path="photo.category" label={t("photoCategory")} value={category} required errors={{}} disabled={busy}
          choices={productionPhotoCategories.map(key=>({value:key,label:view(({outside:"photoOutside",plan:"photoPlan",inside:"photoInside"} as const)[key])}))}
          onChange={key=>{ if (productionPhotoCategories.some(c=>c===key)) setCategory(key as Metadata["category"]); }} />
        <ProfileField id={id+"-file"} label={t("photoFile")} required hint={t("photoHint")}>
          <FilePicker id={id+"-file"} accept={accept} inputLabel={t("photoFile")} busy={busy}
            onFiles={selected=>{setFile(selected[0] ?? null);setAttempted(false);}} />
          {file && <span>{file.name}</span>}
        </ProfileField>
        {attempted && failure && <p role="alert" className="field-error-text">{failure}</p>}
      </div>
    </Panel>
  </>;
}
