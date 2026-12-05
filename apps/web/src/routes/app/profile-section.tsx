import {
  contactsSaveSchema,
  mainInformationSaveSchema,
  personnelWriteSchema,
  documentsWriteSchema,
  certificatesWriteSchema,
  productsSaveSchema,
  productionSaveSchema,
  type ContactsRead,
  type MainInformationRead,
  type PersonnelRead,
  type PersonnelWrite,
  type DocumentsRead,
  type CertificatesRead,
  type ProductsRead,
  type ProductionRead,
  type ProfileFreshnessReview,
  type SectionKind,
  type SectionRead,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router";
import { useTranslations } from "use-intl";
import { useContext, useState, type ReactNode } from "react";
import {ProfileEntryActivity} from "@/features/profile/entry-activity";
import { ProfileUnsavedUploads, ProfileUploadActivity, useReportedIds } from "@/features/profile/upload-activity";
import type { z } from "zod";
import { ProfileReturnedContext } from "@/features/profile/workspace-state";
import { FieldRemarkScope, ReviewAnnotations } from "@/features/profile/review-notes";
import { ProfileWorkspace } from "@/features/profile/workspace";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ContactsForm } from "@/features/profile/contacts-form";
import {
  EditorHeading,
  EditorMissing,
  EditorResult,
  EditorSaveBar,
  EditorState,
} from "@/features/profile/editor-feedback";
import { MainInformationForm } from "@/features/profile/main-form";
import { PersonnelForm } from "@/features/profile/personnel-form";
import { DocumentsForm } from "@/features/profile/documents-form";
import { ProductsForm } from "@/features/profile/products-form";
import { ProductionForm } from "@/features/profile/production-form";
import { ProfileReviewDetails } from "@/features/profile/review-details";
import { ProfileFileHistory } from "@/features/profile/file-history";
import { FreshnessSectionConfirmation } from "@/features/profile/freshness-panel";
import { mergeFileObservations } from "@/features/profile/file-observations";
import { CertificatesForm } from "@/features/profile/certificates-form";
import {
  CertificatesView,
  ContactsView,
  DocumentsView,
  MainInformationView,
  PersonnelView,
  ProductionView,
  ProductsView,
} from "@/features/profile/section-views";
import { routeSection, useSubmissionState } from "@/features/profile/profile-data";
import { UnsavedDialog } from "@/features/profile/unsaved-dialog";
import { useSectionDraft } from "@/features/profile/section-draft";
import { useMissingLabel } from "@/features/profile/missing-label";
import { api, ApiError } from "@/lib/api";
import { useLiveRefresh, useRefreshOrigin } from "@/lib/live-refresh";
import { useOwnProfileScope, useOwnProfileAuthority } from "@/features/profile/scope";
import { NotFoundPage } from "@/routes/not-found";

type ImplementedRead =
  MainInformationRead | ContactsRead | PersonnelRead | DocumentsRead | CertificatesRead | ProductsRead | ProductionRead;

export function ProfileSectionPage() {
  const { section } = useParams();
  const kind = routeSection(section);
  return kind ? <ProfileSectionWorkspace kind={kind}/> : <NotFoundPage/>;
}
export function ProfileSectionWorkspace({kind,home=false}:{kind:SectionKind;home?:boolean}) {
  const scope = useOwnProfileScope();
  return <ProfileWorkspace key={scope.identity} kind={kind} home={home}><ProfileSectionContent key={kind} kind={kind} detailedFreshness={!home}/></ProfileWorkspace>;
}
function ProfileSectionContent({kind,detailedFreshness}:{kind:SectionKind;detailedFreshness:boolean}) {
  const t = useTranslations("profileEditor");
  const returnedProfile=useContext(ProfileReturnedContext);

  const scope = useOwnProfileAuthority("sections", kind);
  const origin = useRefreshOrigin();
  const query = useQuery({
    queryKey: scope.queryKey,
    queryFn: ({ signal }) => scope.read(signal, () => api<SectionRead<ImplementedRead>>(`/v1/profiles/own/sections/${kind}`, {
      signal, passive: origin.passive.current,
    })),
    enabled: scope.allowed,
    refetchOnWindowFocus: false,
    refetchOnReconnect: kind !== "main_information",
  });
  const submission = useSubmissionState(() => kind
    ? origin.run(() => query.refetch({ cancelRefetch: false, throwOnError: true }))
    : Promise.resolve());
  const data =
    scope.allowed && !scope.authorityDenied && !(query.error instanceof ApiError && [401, 403, 404].includes(query.error.status))
      ? query.data
      : undefined;
  useLiveRefresh(kind === "main_information" &&
    (data?.data as MainInformationRead | undefined)?.source?.state === "waiting", 5000, () => {
      if (!query.isFetching) return origin.run(() => query.refetch({ cancelRefetch: false, throwOnError: true }));
    });
  const returned=returnedProfile||data?.profileStatus==="returned";
  return (
    <ReviewAnnotations kind={kind} returned={returned}>
      {data ? (
        kind === "main_information" ? (
          <MainEditor key={kind} initial={data as SectionRead<MainInformationRead>} />
        ) : kind === "contacts" ? (
          <ContactsEditor key={kind} initial={data as SectionRead<ContactsRead>} />
        ) : kind === "personnel" ? (
          <PersonnelEditor initial={data as SectionRead<PersonnelRead>} />
        ) : kind === "documents" ? (
          <DocumentsEditor initial={data as SectionRead<DocumentsRead>} />
        ) : kind === "certificates" ? (
          <CertificatesEditor initial={data as SectionRead<CertificatesRead>} />
        ) : kind === "products" ? (
          <ProductsEditor initial={data as SectionRead<ProductsRead>} />
        ) : (
          <ProductionEditor initial={data as SectionRead<ProductionRead>} />
        )
      ) : (
        <>
          {query.isError || scope.authorityDenied ? (
            <Alert variant="destructive">
              <AlertDescription>{t("loadError")}</AlertDescription>
              <Button variant="outline" onClick={() => void query.refetch()}>
                {t("retry")}
              </Button>
            </Alert>
          ) : (
            <Skeleton className="h-96" />
          )}
        </>
      )}
      {detailedFreshness && data?.profileStatus === "verified" && !submission.isError && !submission.authorityDenied &&
        submission.data?.profileStatus === "verified" && (
          <FreshnessSectionConfirmation key={`${submission.data.profileId}:${kind}`} profileId={submission.data.profileId}
            kind={kind} fields={(section) => <VerifiedSectionFields section={section} />} />
        )}
    </ReviewAnnotations>
  );
}
const mainEditable = (data: MainInformationRead) => data.editable;
const contactsEditable = (data: ContactsRead) => data;
// P1-№6: «Из них нерезиденты» убрано из формы — редактор не отправляет число нерезидентов, сервер хранит прежнее.
const personnelEditable = (data: PersonnelRead): PersonnelWrite => {
  const editable: PersonnelWrite = { ...data.editable };
  delete editable.nonresidentCount;
  return editable;
};
const documentsEditable = (data: DocumentsRead) => data.editable;
const certificatesEditable = (data: CertificatesRead) => data.editable;
const productsEditable = (data: ProductsRead) => data.editable;
const productionEditable = (data: ProductionRead) => data.editable;

/** Render the accepted payload with the same labels as the editor without altering local form state. */
function VerifiedSectionFields({ section }: { section: ProfileFreshnessReview["section"] }) {
  const locked = { disabled: true, errors: {}, onChange: () => {} };
  switch (section.kind) {
    case "main_information": return <>
      <MainInformationForm {...locked} source={section.data} value={section.data.editable} />
    </>;
    case "contacts": return <ContactsForm {...locked} value={section.data} />;
    case "personnel": return <PersonnelForm {...locked} source={section.data} value={section.data.editable} />;
    case "products": return <ProductsForm {...locked} source={section.data} value={section.data.editable} />;
    case "production": return <ProductionForm {...locked} source={section.data} value={section.data.editable} />;
    case "certificates": return <CertificatesForm {...locked} source={section.data} value={section.data.editable} />;
    case "documents": return <DocumentsForm {...locked} source={section.data} value={section.data.editable} />;
  }
}

function PersonnelEditor({ initial }: { initial: SectionRead<PersonnelRead> }) {
  return (
    <AdditionalEditor
      kind="personnel"
      initial={initial}
      editable={personnelEditable}
      schema={personnelWriteSchema}
      form={(props) => <PersonnelForm {...props} />}
      view={(data) => <PersonnelView data={data} />}
    />
  );
}
function DocumentsEditor({ initial }: { initial: SectionRead<DocumentsRead> }) {
  return (
    <AdditionalEditor
      kind="documents"
      initial={initial}
      editable={documentsEditable}
      schema={documentsWriteSchema}
      form={(props) => <DocumentsForm {...props} />}
      view={(data) => <DocumentsView data={data} />}
    />
  );
}
function CertificatesEditor({ initial }: { initial: SectionRead<CertificatesRead> }) {
  return (
    <AdditionalEditor
      kind="certificates"
      initial={initial}
      editable={certificatesEditable}
      schema={certificatesWriteSchema}
      form={(props) => <CertificatesForm {...props} />}
      view={(data) => <CertificatesView data={data} />}
    />
  );
}
function ProductsEditor({ initial }: { initial: SectionRead<ProductsRead> }) {
  return (
    <AdditionalEditor
      kind="products"
      initial={initial}
      editable={productsEditable}
      schema={productsSaveSchema}
      form={(props) => <ProductsForm {...props} />}
      view={(data) => <ProductsView data={data} />}
    />
  );
}
function ProductionEditor({ initial }: { initial: SectionRead<ProductionRead> }) {
  return (
    <AdditionalEditor
      kind="production"
      initial={initial}
      editable={productionEditable}
      schema={productionSaveSchema}
      form={(props) => <ProductionForm {...props} />}
      view={(data) => <ProductionView data={data} />}
    />
  );
}
function AdditionalEditor<Read, Write>({
  kind,
  initial,
  editable,
  schema,
  form,
  view,
}: {
  kind: SectionKind;
  initial: SectionRead<Read>;
  editable: (data: Read) => Write;
  schema: z.ZodType<Write>;
  form: (props: {
    value: Write;
    source: Read;
    onChange: (value: Write) => void;
    disabled: boolean;
    errors: Record<string, string>;
  }) => ReactNode;
  /** Просмотр раздела в карточках прототипа (MFR-02); форма — только в режиме правки. */
  view: (data: Read) => ReactNode;
}) {
  const [uploadIds, reportActivity] = useReportedIds();
  const [entryIds, reportEntry]=useReportedIds();
  const [unsavedFiles, reportUnsaved] = useReportedIds();
  const uploading = uploadIds.size > 0;
  const editor = useSectionDraft(kind, initial, editable, schema, uploading, entryIds.size>0);
  const label = useMissingLabel(kind);
  const reading = editor.disabled && !editor.saving;
  const source = mergeFileObservations(editor.server.data, initial.data);
  return (
    <>
      <EditorHeading kind={kind} section={editor.server} />
      <EditorState {...editor.server} editing={editor.editing} />
      {reading ? (
        <FieldRemarkScope kind={kind} editable={editable(editor.server.data)} original={editable(editor.server.data)} revisionId={editor.server.revisionId}>
          {view(source)}
        </FieldRemarkScope>
      ) : (
      <form id="mfr-profile-section-form" className="mfr-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!editor.disabled) void editor.save();
        }}
      >
        <ProfileEntryActivity value={reportEntry}><ProfileUploadActivity.Provider value={reportActivity}>
          <ProfileUnsavedUploads.Provider value={reportUnsaved}>
            <FieldRemarkScope kind={kind} editable={editor.draft} original={editable(editor.server.data)} revisionId={editor.server.revisionId}>
            {form({
              value: editor.draft,
              source,
              onChange: editor.change,
              disabled: editor.disabled,
              errors: editor.errors,
            })}</FieldRemarkScope>
          </ProfileUnsavedUploads.Provider>
        </ProfileUploadActivity.Provider></ProfileEntryActivity>
      </form>
      )}
      {!reading && <EditorMissing section={editor.server} fieldLabel={label} />}
      {!reading && <EditorTools kind={kind} files status={initial.profileStatus} />}
      <EditorResult failure={editor.failure} saved={editor.saved} reload={() => void editor.reload()} />
      <EditorSaveBar
        {...editor}
        uploading={uploading}
        readOnly={initial.readOnly}
        save={() => void editor.save()}
        edit={() => editor.setEditing(true)}
      />
      <UnsavedDialog {...editor.navigationGuard} files={unsavedFiles.size > 0} />
    </>
  );
}

function MainEditor({ initial }: { initial: SectionRead<MainInformationRead> }) {
  const [uploads, report] = useReportedIds();
  const [unsavedFiles, reportUnsaved] = useReportedIds();
  const editor = useSectionDraft("main_information", initial, mainEditable, mainInformationSaveSchema, uploads.size>0);
  const label = useMissingLabel("main_information");
  return (
    <>
      <EditorHeading kind="main_information" section={initial} />
      <EditorState {...initial} editing={editor.editing} />
      {/* PP:598: the read view is not a form in the prototype: cards of properties (MainInformationView). */}
      {editor.disabled && !editor.saving ? (
        <FieldRemarkScope kind="main_information" editable={editor.server.data.editable} original={editor.server.data.editable} revisionId={editor.server.revisionId}>
          <MainInformationView data={{ ...initial.data, editable: editor.server.data.editable }} />
        </FieldRemarkScope>
      ) : (
      <form id="mfr-profile-section-form" className="mfr-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!editor.disabled) void editor.save();
        }}
      >
        <ProfileUploadActivity.Provider value={report}>
          <ProfileUnsavedUploads.Provider value={reportUnsaved}>
            <FieldRemarkScope kind="main_information" editable={editor.draft} original={editor.server.data.editable} revisionId={editor.server.revisionId}><MainInformationForm
              value={editor.draft}
              source={initial.data}
              onChange={editor.change}
              disabled={editor.disabled}
              errors={editor.errors}
            /></FieldRemarkScope>
          </ProfileUnsavedUploads.Provider>
        </ProfileUploadActivity.Provider>
      </form>
      )}
      {!(editor.disabled && !editor.saving) && <EditorMissing section={editor.server} fieldLabel={label} />}
      {!(editor.disabled && !editor.saving) && <EditorTools kind="main_information" files status={initial.profileStatus} />}
      <EditorResult failure={editor.failure} saved={editor.saved} reload={() => void editor.reload()} />
      <EditorSaveBar
        {...editor}
        uploading={uploads.size>0}
        readOnly={initial.readOnly}
        save={() => void editor.save()}
        edit={() => editor.setEditing(true)}
      />
      <UnsavedDialog {...editor.navigationGuard} files={unsavedFiles.size > 0} />
    </>
  );
}
function ContactsEditor({ initial }: { initial: SectionRead<ContactsRead> }) {
  const [entryOpen, setEntryOpen] = useState(false);
  const editor = useSectionDraft("contacts", initial, contactsEditable, contactsSaveSchema, false, entryOpen);
  const label = useMissingLabel("contacts");
  return (
    <>
      <EditorHeading kind="contacts" section={initial} />
      <EditorState {...initial} editing={editor.editing} />
      {editor.disabled && !editor.saving ? (
        <FieldRemarkScope kind="contacts" editable={editor.server.data} original={editor.server.data} revisionId={editor.server.revisionId}>
          <ContactsView data={editor.server.data} />
        </FieldRemarkScope>
      ) : (
      <form id="mfr-profile-section-form" className="mfr-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!editor.disabled) void editor.save();
        }}
      >
        <FieldRemarkScope kind="contacts" editable={editor.draft} original={editor.server.data} revisionId={editor.server.revisionId}><ContactsForm
          value={editor.draft}
          onChange={editor.change}
          disabled={editor.disabled}
          errors={editor.errors}
          onPanelChange={setEntryOpen}
        /></FieldRemarkScope>
      </form>
      )}
      {!(editor.disabled && !editor.saving) && <EditorMissing section={editor.server} fieldLabel={label} />}
      {!(editor.disabled && !editor.saving) && <EditorTools kind="contacts" status={initial.profileStatus} />}
      <EditorResult failure={editor.failure} saved={editor.saved} reload={() => void editor.reload()} />
      <EditorSaveBar
        {...editor}
        readOnly={initial.readOnly}
        save={() => void editor.save()}
        edit={() => editor.setEditing(true)}
      />
      <UnsavedDialog {...editor.navigationGuard} />
    </>
  );
}

/**
 * История файлов раздела и решения по последней рассмотренной версии (MAN-44, REV-06…08). В прототипе этих блоков нет;
 * в просмотре они скрыты, а в режиме правки собраны в одну карточку раздела в стиле прототипа (`profile-card`).
 */
function EditorTools({ kind, files = false, status }: { kind: SectionKind; files?: boolean; status: string }) {
  const t = useTranslations("profileView");
  const returned = useContext(ProfileReturnedContext) || status === "returned";
  return (
    <section className="profile-card mfr-card" data-profile-editor-tools={kind}>
      <header className="profile-card-header">
        <div>
          <h3>{t("editorTools")}</h3>
          <p className="section-subtitle">{t("editorToolsHint")}</p>
        </div>
      </header>
      <div className="profile-card-body mfr-editor-tools">
        {files && <ProfileFileHistory kind={kind} />}
        <ProfileReviewDetails key={kind + String(returned)} kind={kind} returned={returned} />
      </div>
    </section>
  );
}
