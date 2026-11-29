import {
  contactsWriteSchema,
  mainInformationWriteSchema,
  personnelWriteSchema,
  documentsWriteSchema,
  certificatesWriteSchema,
  productsWriteSchema,
  productionWriteSchema,
  type ContactsRead,
  type MainInformationRead,
  type PersonnelRead,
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
import { useCallback, useContext, useState, type ReactNode } from "react";
import { ProfileUploadActivity } from "@/features/profile/upload-activity";
import type { z } from "zod";
import { ProfileReturnedContext } from "@/features/profile/workspace-state";
import { ReviewAnnotations } from "@/features/profile/review-notes";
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
import { routeSection, useSubmissionState } from "@/features/profile/profile-data";
import { UnsavedDialog } from "@/features/profile/unsaved-dialog";
import { useSectionDraft } from "@/features/profile/section-draft";
import { useFormat } from "@/i18n/format";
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
      {data && <ProfileReviewDetails key={kind+String(returned)} kind={kind} returned={returned} />}
    </ReviewAnnotations>
  );
}
const mainEditable = (data: MainInformationRead) => data.editable;
const contactsEditable = (data: ContactsRead) => data;
const personnelEditable = (data: PersonnelRead) => data.editable;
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
    case "contacts": return <ContactsForm {...locked} value={section.data} onError={() => {}} />;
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
    />
  );
}
function ProductsEditor({ initial }: { initial: SectionRead<ProductsRead> }) {
  return (
    <AdditionalEditor
      kind="products"
      initial={initial}
      editable={productsEditable}
      schema={productsWriteSchema}
      form={(props) => <ProductsForm {...props} />}
    />
  );
}
function ProductionEditor({ initial }: { initial: SectionRead<ProductionRead> }) {
  return (
    <AdditionalEditor
      kind="production"
      initial={initial}
      editable={productionEditable}
      schema={productionWriteSchema}
      form={(props) => <ProductionForm {...props} />}
    />
  );
}
function AdditionalEditor<Read, Write>({
  kind,
  initial,
  editable,
  schema,
  form,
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
}) {
  const [uploadIds, setUploadIds] = useState<Set<string>>(() => new Set());
  const reportActivity = useCallback(
    (id: string, active: boolean) =>
      setUploadIds((previous) => {
        if (previous.has(id) === active) return previous;
        const next = new Set(previous);
        if (active) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const uploading = uploadIds.size > 0;
  const editor = useSectionDraft(kind, initial, editable, schema, uploading);
  const label = useMissingLabel(kind);
  return (
    <>
      <EditorHeading kind={kind} section={editor.server} />
      <EditorState {...editor.server} />
      <form id="mfr-profile-section-form" className="mfr-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!editor.disabled) void editor.save();
        }}
      >
        <ProfileUploadActivity.Provider value={reportActivity}>
          {form({
            value: editor.draft,
            source: mergeFileObservations(editor.server.data, initial.data),
            onChange: editor.change,
            disabled: editor.disabled,
            errors: editor.errors,
          })}
        </ProfileUploadActivity.Provider>
      </form>
      <EditorMissing section={editor.server} fieldLabel={label} />
      <ProfileFileHistory kind={kind} />
      <EditorResult failure={editor.failure} saved={editor.saved} reload={() => void editor.reload()} />
      <EditorSaveBar
        {...editor}
        uploading={uploading}
        readOnly={initial.readOnly}
        save={() => void editor.save()}
        edit={() => editor.setEditing(true)}
      />
      <UnsavedDialog {...editor.navigationGuard} />
    </>
  );
}

function MainEditor({ initial }: { initial: SectionRead<MainInformationRead> }) {
  const [uploads,setUploads]=useState<Set<string>>(()=>new Set());
  const report=useCallback((id:string,active:boolean)=>setUploads(prev=>{
    if(prev.has(id)===active)return prev;const next=new Set(prev);if(active)next.add(id);else next.delete(id);return next;
  }),[]);
  const editor = useSectionDraft("main_information", initial, mainEditable, mainInformationWriteSchema, uploads.size>0);
  const label = useMissingLabel("main_information");
  return (
    <>
      <EditorHeading kind="main_information" section={initial} />
      <EditorState {...initial} />
      <form id="mfr-profile-section-form" className="mfr-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!editor.disabled) void editor.save();
        }}
      >
        <ProfileUploadActivity.Provider value={report}><MainInformationForm
          value={editor.draft}
          source={initial.data}
          onChange={editor.change}
          disabled={editor.disabled}
          errors={editor.errors}
        /></ProfileUploadActivity.Provider>
      </form>
      <EditorMissing section={editor.server} fieldLabel={label} />
      <ProfileFileHistory kind="main_information"/>
      <EditorResult failure={editor.failure} saved={editor.saved} reload={() => void editor.reload()} />
      <EditorSaveBar
        {...editor}
        uploading={uploads.size>0}
        readOnly={initial.readOnly}
        save={() => void editor.save()}
        edit={() => editor.setEditing(true)}
      />
      <UnsavedDialog {...editor.navigationGuard} />
    </>
  );
}
function ContactsEditor({ initial }: { initial: SectionRead<ContactsRead> }) {
  const editor = useSectionDraft("contacts", initial, contactsEditable, contactsWriteSchema);
  const label = useMissingLabel("contacts");
  return (
    <>
      <EditorHeading kind="contacts" section={initial} />
      <EditorState {...initial} />
      <form id="mfr-profile-section-form" className="mfr-stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!editor.disabled) void editor.save();
        }}
      >
        <ContactsForm
          value={editor.draft}
          onChange={editor.change}
          disabled={editor.disabled}
          errors={editor.errors}
          onError={(path, code) => editor.setErrors((previous) => ({ ...previous, [path]: code }))}
        />
      </form>
      <EditorMissing section={editor.server} fieldLabel={label} />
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
function useMissingLabel(kind: SectionKind) {
  const t = useTranslations("profileEditor");
  const format = useFormat();
  const personnel = useTranslations("profilePersonnel");
  const documents = useTranslations("profileDocuments");
  const certificates = useTranslations("profileCertificates");
  const products = useTranslations("profileProducts");
  const production = useTranslations("profileProduction");
  return (path: string) => {
    const [list, index, field] = path.split(".");
    if (list === "sites" && field)
      return `${t("siteNumber", { number: format.number(Number(index) + 1) })} — ${t(field === "address" ? "productionAddress" : field === "regionId" ? "region" : "city")}`;
    if (list === "contacts" && field)
      return `${t("contactNumber", { number: format.number(Number(index) + 1) })} — ${t(field === "roleId" ? "role" : (field as "fullName" | "position" | "email" | "phone"))}`;
    if (kind === "personnel")
      return personnel(
        ["managersCount", "engineersCount", "productionWorkersCount", "nonresidentCount","citizenCount"].includes(list)
          ? list
          : list === "cvFileIds"
            ? "cvs"
            : "organisationCharts",
      );
    if (kind === "documents")
      return /^\d+$/.test(index ?? "")
        ? documents("requiredNumber", { number: format.number(Number(index) + 1) })
        : documents("title");
    if (kind === "certificates")
      return /^\d+$/.test(index ?? "")
        ? certificates("requiredNumber", { number: format.number(Number(index) + 1) })
        : certificates("title");
    if (kind === "products")
      return list === "products" && /^\d+$/.test(index ?? "")
        ? products("number", { number: format.number(Number(index) + 1) })
        : products("title");
    if (kind === "production") return production("equipment");
    return t(path === "companyPhone" ? "companyPhone" : kind === "contacts" ? "contactsTitle" : "sitesTitle");
  };
}
