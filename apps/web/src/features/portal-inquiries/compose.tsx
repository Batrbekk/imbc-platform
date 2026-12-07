import { useEffect, useRef, useState } from "react";
import { SearchCombobox } from "@/portal/ui/search-combobox";
import { useLocale, useTranslations } from "use-intl";
import { useQuery } from "@tanstack/react-query";
import {
  CATALOG_DOWNLOAD_CONTEXT_HEADER,
  type SectionKind,
  catalogPublicPageSchema,
  catalogPublicCompanySchema,
  type LegalFormCode,
  type PortalInquiryAttachment,
  type PortalInquiryDetail,
} from "@imbc/contracts";
import { Button } from "@/portal/ui/button";
import { Choice } from "@/portal/ui/choice";
import { Field, inputClass } from "@/portal/ui/field";
import { CompanyLogo } from "@/portal/ui/logo";
import { Panel } from "@/portal/ui/panel";
import { useEditedSince } from "@/portal/ui/panel-dirty";
import { useLegalFormLabels } from "@/features/catalogue/legal-form-label";
import { type Transport } from "./client";
import { useDiscardOnLeave } from "./discard";
import { Uploads } from "./files";
import { REQUEST_CARDS, isRequestCard, requestSection, type RequestSection } from "./request-sections";
import { useSubmit } from "./submit";

// Only the selected published recipient is retained here; the form never stores the profile's contacts.
const recipientSchema = catalogPublicCompanySchema
  .pick({ contractVersion: true, view: true, profileId: true, nameRu: true, nameEn: true, bin: true, legalForm: true })
  .strip();
export function Compose({
  kind,
  visible = true,
  initialProfile,
  initialSection,
  client,
  identity,
  onClose,
  onSaved,
  onRefused,
}: {
  kind: "manufacturer" | "imbc";
  visible?: boolean;
  initialProfile: string | null;
  initialSection: string | null;
  client: Transport;
  identity: string;
  onClose: () => void;
  onSaved: (data: PortalInquiryDetail) => void;
  onRefused: (e: unknown) => void;
}) {
  const t = useTranslations("portalInquiries"),
    sections = useTranslations("operatorRequests.sections"),
    locale = useLocale(),
    imbc = kind === "imbc";
  const [subject, setSubject] = useState(""),
    [body, setBody] = useState(""),
    [section, setSection] = useState<RequestSection | "">(requestSection(initialSection) ?? ""),
    [anonymous, setAnonymous] = useState(true),
    [files, setFiles] = useState<PortalInquiryAttachment[]>([]),
    [uploadBatch, setUploadBatch] = useState<AbortSignal | null>(null),
    [errors, setErrors] = useState({ company: "", subject: "", message: "" });
  const labelSection = (s: string) => isRequestCard(s) ? t("cards." + s) : sections(s);
  const [q, setQ] = useState(""),
    [term, setTerm] = useState(""),
    [chosen, setChosen] = useState<{ id: string; name: string; bin: string; legalForm?: LegalFormCode | null } | null>(null);
  // Delta v1.4: короткая форма собственности рядом с БИН («БИН … · ТОО»).
  const formLabel = useLegalFormLabels();
  const binLine = (item: { bin: string; legalForm?: LegalFormCode | null }) =>
    [t("binValue", { bin: item.bin }), formLabel(item.legalForm)].filter(Boolean).join(" · ");
  useEffect(() => {
    const timer = setTimeout(() => setTerm(q.trim()), 250);
    return () => clearTimeout(timer);
  }, [q]);
  const head = { [CATALOG_DOWNLOAD_CONTEXT_HEADER]: identity };
  const fixed = useQuery({
    queryKey: ["inquiry-company", identity, initialProfile],
    enabled: visible && !!initialProfile,
    retry: false,
    queryFn: async ({ signal }) => {
      const p = recipientSchema.parse(
        await client.request("/v1/catalog/companies/" + initialProfile, { signal, headers: head }),
      );
      if (p.profileId !== initialProfile) throw Error("Profile mismatch");
      return { id: p.profileId, name: (locale === "en" ? p.nameEn : p.nameRu) || p.nameRu, bin: p.bin, legalForm: p.legalForm ?? null };
    },
  });
  const search = useQuery({
    queryKey: ["inquiry-company-search", identity, term],
    // `updateCombo`: без ввода список показывает первые компании каталога.
    enabled: visible && !initialProfile && !chosen,
    retry: false,
    queryFn: async ({ signal }) =>
      catalogPublicPageSchema.parse(
        await client.request("/v1/catalog/search?" + new URLSearchParams({ ...(term ? { q: term } : {}), page: "1", pageSize: "10" }), {
          signal,
          headers: head,
        }),
      ),
  });
  const company = initialProfile ? fixed.data : chosen;
  // P1-03: после подтверждённой отправки вложения принадлежат сообщению; закрытая без отправки форма их удаляет.
  const delivered = useRef(false);
  const save = useSubmit(
    client,
    null,
    (detail) => {
      delivered.current = true;
      onSaved(detail);
    },
    onRefused,
  );
  const uploading = uploadBatch !== null;
  // The picker aborts its own batch on unmount. A late abort or completion must not unlock a newer batch.
  function uploadChanged(busy: boolean, batch: AbortSignal) {
    const finish = () => setUploadBatch(current => current === batch ? null : current);
    if (busy) {
      setUploadBatch(batch);
      batch.addEventListener("abort", finish, { once: true });
    } else finish();
  }
  const locked = uploading || save.sending || save.uncertain;
  // Правка — отличие от значений при открытии: предвыбранный раздел и получатель правкой не считаются (как в прототипе).
  const edited = useEditedSince({ subject, body, files: files.map((x) => x.id), chosen: chosen?.id ?? null, q, section, anonymous });
  useDiscardOnLeave(client, files, () => delivered.current || save.sending || save.uncertain);
  const clear = (key: keyof typeof errors) => setErrors((e) => (e[key] ? { ...e, [key]: "" } : e));
  /** `submitRequest`: ошибки у полей (`aria-invalid`), фокус — на первое ошибочное поле. */
  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (uploading || save.sending) return;
    if (!save.uncertain) {
      const next = {
        company: !imbc && !company ? t("errorCompany") : imbc && !initialProfile && q.trim() && !company ? t("errorOptionalCompany") : "",
        subject: imbc && !subject.trim() ? t("errorSubject") : "",
        message: !body.trim() ? t("errorMessage") : "",
      };
      setErrors(next);
      const first = (["company", "subject", "message"] as const).find((key) => next[key]);
      if (first) {
        document.getElementById(`final-request-${first}`)?.focus();
        return;
      }
    }
    const summary = imbc
      ? subject.trim()
      : section
        ? t("sectionInquiry", { section: labelSection(section) })
        : t("newManufacturer");
    void save.submit({
      counterparty: kind,
      ...(company ? { profileId: company.id } : {}),
      ...(section && !imbc ? { sectionKind: (isRequestCard(section) ? REQUEST_CARDS[section] : section) satisfies SectionKind } : {}),
      subject: summary,
      body: body.trim(),
      anonymous: !imbc && anonymous,
      attachmentIds: files.map((x) => x.id),
    });
  }
  const errorLine = (key: keyof typeof errors) => (
    <p id={`final-request-${key}-error`} className="text-xs text-red-700 mt-1.5 whitespace-pre-line" role="alert">
      {errors[key]}
    </p>
  );
  const nameOf = (p: { nameRu: string; nameEn?: string | null }) => (locale === "en" ? p.nameEn : p.nameRu) || p.nameRu;
  const recipient = initialProfile ? (
    company ? (
      <div className="profile-recipient">
        <span className="text-xs text-slate-500">{t(imbc ? "relatedCompany" : "recipient")}</span>
        <div className="flex items-center gap-3 mt-2">
          <CompanyLogo name={company.name} />
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-slate-900">{company.name}</div>
            <div className="text-xs text-slate-500 mt-1 tabular-nums">{binLine(company)}</div>
          </div>
        </div>
      </div>
    ) : (
      <p role={fixed.isError ? "alert" : "status"}>{t(fixed.isError ? "unavailable" : "loading")}</p>
    )
  ) : (
    <Field
      label={imbc ? t("optionalCompany") : t("manufacturer")}
      required={!imbc}
      id="final-request-company"
    >
      {/* Общий выпадающий список с поиском (shadcn combobox): по ширине поля, не обрезается рамкой шторки. */}
      <SearchCombobox<{ profileId: string; name: string; bin: string; legalForm?: LegalFormCode | null }>
        id="final-request-company"
        label={imbc ? t("optionalCompany") : t("manufacturer")}
        initiallyOpen={!imbc}
        items={(search.data?.items ?? []).map((p) => ({ profileId: p.profileId, name: nameOf(p), bin: p.bin, legalForm: p.legalForm ?? null }))}
        value={chosen ? { profileId: chosen.id, name: chosen.name, bin: chosen.bin, legalForm: chosen.legalForm ?? null } : null}
        inputValue={q}
        // P1-03: Base UI сообщает название выбранного варианта сразу после `onValueChange`, когда замыкание
        // ещё видит прежний `chosen === null`. Выбор сбрасывается только правкой текста, по текущему состоянию.
        onInputValueChange={(next) => {
          setQ(next);
          setChosen((current) => (current && next !== current.name ? null : current));
          clear("company");
        }}
        onValueChange={(item) => {
          setChosen(item ? { id: item.profileId, name: item.name, bin: item.bin, legalForm: item.legalForm ?? null } : null);
          setQ(item?.name ?? "");
          clear("company");
        }}
        itemKey={(item) => item.profileId}
        itemLabel={(item) => item.name}
        itemDescription={binLine}
        placeholder={t("companyPlaceholder")}
        empty={t(search.isPending ? "loading" : search.isError ? "loadError" : "noCompanies")}
        disabled={locked}
        invalid={!!errors.company}
      />
      {errorLine("company")}
    </Field>
  );
  return (
    <Panel
      open={visible}
      profile
      kind="request"
      title={t(imbc ? "newImbc" : "newManufacturer")}
      icon="chat-circle-text"
      dirty={edited || uploading}
      onClose={() => {
        if (!save.sending && !uploading) onClose();
      }}
      footer={
        <>
          <Button label={t("cancel")} data-fa="close-panel" />
          <button
            id="final-request-submit"
            type="submit"
            form="final-request-form"
            className="profile-primary"
            disabled={save.sending || uploading || (!!initialProfile && !company)}
          >
            {t(save.sending ? "sending" : save.uncertain ? "tryAgain" : "sendInquiry")}
          </button>
        </>
      }
    >
      <form id="final-request-form" data-request-kind={kind} className="space-y-4" noValidate onSubmit={submit}>
        {!imbc ? recipient : null}
        {imbc ? (
          <Field label={t("subject")} required id="final-request-subject">
            <input
              autoFocus
              id="final-request-subject"
              name="subject"
              className={inputClass}
              disabled={locked}
              maxLength={120}
              required
              aria-describedby="final-request-subject-error"
              aria-invalid={errors.subject ? true : undefined}
              value={subject}
              placeholder={t("brief")}
              onChange={(e) => {
                setSubject(e.target.value);
                if (e.target.value.trim()) clear("subject");
              }}
            />
            {errorLine("subject")}
          </Field>
        ) : (
          <Field label={t("section")} id="final-request-section">
            <Choice
              id="final-request-section"
              name="section"
              ariaLabel={t("section")}
              value={section}
              options={[
                { value: "", label: t("selectSection") },
                ...Object.keys(REQUEST_CARDS).map((x) => ({ value: x, label: labelSection(x) })),
                ...(section && !isRequestCard(section) ? [{ value: section, label: labelSection(section) }] : []),
              ]}
              onChange={(v) => {
                if (!locked) setSection(requestSection(v) ?? "");
              }}
            />
          </Field>
        )}
        <Field label={t(imbc ? "body" : "question")} required id="final-request-message">
          <textarea
            autoFocus={!imbc && !!initialProfile}
            id="final-request-message"
            name="message"
            className="profile-textarea"
            rows={4}
            maxLength={5000}
            disabled={locked}
            required
            aria-describedby="final-request-message-error"
            aria-invalid={errors.message ? true : undefined}
            placeholder={t("bodyHint")}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              if (e.target.value.trim()) clear("message");
            }}
          />
          {errorLine("message")}
        </Field>
        {imbc ? (
          recipient
        ) : (
          <div className="profile-privacy">
            <label className="flex items-start gap-2 text-[13px] font-medium text-slate-800">
              <input
                id="final-request-private"
                type="checkbox"
                name="private"
                checked={anonymous}
                onChange={(e) => setAnonymous(e.target.checked)}
                disabled={locked}
                className="mt-0.5 w-4 h-4 accent-primary"
              />
              <span>{t("privacy")}</span>
            </label>
            <p id="final-request-private-hint" className="text-xs text-slate-500 leading-relaxed mt-2">
              {t(anonymous ? "privacyHint" : "privacyOffHint")}
            </p>
          </div>
        )}
        <Uploads
          client={client}
          files={files}
          change={setFiles}
          busy={uploading}
          onBusy={uploadChanged}
          id="request-files"
          variant="chips"
          locked={save.sending || save.uncertain}
        />
        <p className="text-xs text-slate-500 leading-relaxed">{t("replyOnce")}</p>
        <p className="conversation-error" role="alert">
          {save.failed ? t("writeError") : ""}
        </p>
      </form>
    </Panel>
  );
}
