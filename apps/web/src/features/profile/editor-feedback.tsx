import { displayCompleteness, type SectionKind, type SectionOverview } from "@imbc/contracts";
import { useContext, type ReactNode } from "react";
import { ProfileEditModeContext, ProfileReviewLockContext, ProfileReturnedContext } from "./workspace-state";
import { useNavigate } from "react-router";
import { sectionPath } from "./profile-data";
import { Icon } from "@/portal/ui/icon";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { useTranslations } from "use-intl";

import { Button } from "@/portal/ui/button";
import { ProfileNotice } from "./profile-card";
import { Disclosure } from "@/portal/ui/disclosure";
import { useFormat } from "@/i18n/format";
import { fieldId } from "./form-data";

export function EditorHeading({ kind, section }: { kind: SectionKind; section: SectionOverview }) {
  const t = useTranslations("profileEditor");
  const profile = useTranslations("profile");
  const format = useFormat();
  return (
    <div className="sr-only">
      <h2>{t(`sections.${kind}`)}</h2>
      <span>{profile(`statusValue.${section.profileStatus}`)}</span>
      <span>
        {t("completenessLabel", { percent: format.number(displayCompleteness(section.completeness.percent)) })}
      </span>
    </div>
  );
}
export function EditorState({
  readOnly,
  profileStatus,
  hasWorkingChanges,
  editing = false,
}: Pick<SectionOverview, "readOnly" | "profileStatus" | "hasWorkingChanges"> & { editing?: boolean }) {
  const t = useTranslations("profileEditor");
  const returned = useContext(ProfileReturnedContext),
    locked = useContext(ProfileReviewLockContext),
    // Inside the workspace «Редактировать профиль» stands in the sidebar (prototype, PP:577) and the
    // workspace shows the review notices; the section adds only the "saved but not sent" status (MAN-46).
    workspace = useContext(ProfileEditModeContext) !== null,
    // На телефоне профиль только для просмотра: рабочая область уже показывает «Редактирование доступно в
    // десктопной версии» (PP:584), подсказка «Нажмите «Редактировать»» там указывала бы на отсутствующую кнопку.
    mobile = useSmallScreen();
  if (workspace || mobile) {
    const label = readOnly || locked ? "locked" : profileStatus === "verified" && !returned && hasWorkingChanges ? "workingChanges" : null;
    return label ? (
      <div className="mfr-notice" role="status">
        <Icon name="info" />
        <span>{t(label)}</span>
      </div>
    ) : null;
  }
  // `alert(title)` прототипа (PP:348): плашка `mfr-notice` вместо shadcn Alert (решение владельца 06.12.2026).
  return readOnly || locked ? (
    <ProfileNotice role="status" title={t("locked")} />
  ) : profileStatus === "verified" && !returned && !(editing && !hasWorkingChanges) ? (
    // MAN-45: the "press Edit" hint is for the read view only; in edit mode it would point at a
    // button that is no longer there.
    <ProfileNotice role="status" title={hasWorkingChanges ? t("workingChanges") : t("verifiedHint")} />
  ) : null;
}
export function EditorResult({
  failure,
  saved,
  reload,
}: {
  failure: string | null;
  saved: boolean;
  reload: () => void;
}) {
  const t = useTranslations("profileEditor");
  const known = [
    "section_changed",
    "profile_locked",
    "section_unavailable",
    "request_too_large",
    "validation",
    "duplicate_product",
    "forbidden",
    "busy",
    "file_content_unavailable",
    "file_content_corrupt",
    "storage_unavailable",
  ];
  return failure ? (
    <ProfileNotice role="alert" warning title={t(`errors.${known.includes(failure) ? failure : "internal"}`)}>
      {failure === "section_changed" && (
        <div className="mt-2">
          <Button small label={t("reloadReplace")} onClick={reload} />
        </div>
      )}
    </ProfileNotice>
  ) : saved ? (
    <p role="status" className="text-sm text-primary">
      {t("saved")}
    </p>
  ) : null;
}
const steps: SectionKind[] = ['main_information','contacts','personnel','certificates','documents','products','production'];
export function EditorSaveBar({
  kind,
  editing,
  readOnly,
  saving,
  uploading = false,
  dirty,
  save,
  cancel,
  edit,
}: {
  editing: boolean;
  readOnly: boolean;
  saving: boolean;
  uploading?: boolean;
  dirty: boolean;
  kind: SectionKind;
  save: () => Promise<boolean | undefined>;
  cancel: () => void;
  /** Only outside the workspace: there «Редактировать профиль» is in the sidebar. */
  edit?: () => void;
}) {
  const t = useTranslations("profileEditor");
  const mobile = useSmallScreen(),
    locked = useContext(ProfileReviewLockContext),
    workspace = useContext(ProfileEditModeContext) !== null;
  const workspaceText = useTranslations("manufacturerProfileWorkspace");
  const navigate = useNavigate(), next = steps[steps.indexOf(kind)+1];
  if (mobile || readOnly || locked || (!editing && (workspace || !edit))) return null;
  return (
    <footer className="mfr-form-footer">
      {editing ? (
        <>
          <Button label={t("cancel")} disabled={saving || uploading} onClick={cancel} />
          <Button label={kind === "documents" && !saving ? workspaceText("saveDraft") : t(saving ? "saving" : "save")} disabled={saving || uploading || !dirty} onClick={() => void save()} />
          {next && <Button primary label={t('continueTo',{section:t('sections.'+next)})} disabled={saving || uploading} onClick={async () => { if (!dirty || await save()) void navigate(sectionPath(next)); }} />}
        </>
      ) : (
        <Button primary label={t("edit")} onClick={edit} />
      )}
    </footer>
  );
}
export function EditorMissing({
  section,
  fieldLabel,
}: {
  section: SectionOverview;
  fieldLabel: (path: string) => ReactNode;
}) {
  const t = useTranslations("profileEditor");
  return section.completeness.missing.length ? (
    <Disclosure title={t("missingTitle")}>
      <ul className="space-y-1 text-sm">
        {section.completeness.missing.map((missing) => (
          <li key={`${missing.path}-${missing.code}`}>
            <a className="text-primary underline-offset-4 hover:underline" href={`#${fieldId(missing.path)}`}>
              {fieldLabel(missing.path)}
            </a>
          </li>
        ))}
      </ul>
    </Disclosure>
  ) : null;
}
