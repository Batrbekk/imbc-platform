import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useQuery } from "@tanstack/react-query";
import {
  CATALOG_DOWNLOAD_CONTEXT_HEADER,
  SECTION_KINDS,
  catalogPublicPageSchema,
  catalogPublicCompanySchema,
  type PortalInquiryAttachment,
  type PortalInquiryDetail,
} from "@imbc/contracts";
import { Button } from "@/portal/ui/button";
import { Choice } from "@/portal/ui/choice";
import { Field, inputClass } from "@/portal/ui/field";
import { CompanyLogo } from "@/portal/ui/logo";
import { Panel } from "@/portal/ui/panel";
import { type Transport } from "./client";
import { Uploads } from "./files";
import { useSubmit } from "./submit";

// Only the selected published recipient is retained here; the form never stores the profile's contacts.
const recipientSchema = catalogPublicCompanySchema
  .pick({ contractVersion: true, view: true, profileId: true, nameRu: true, nameEn: true, bin: true })
  .strip();
export function Compose({
  kind,
  initialProfile,
  initialSection,
  client,
  identity,
  onClose,
  onSaved,
  onRefused,
}: {
  kind: "manufacturer" | "imbc";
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
    [section, setSection] = useState(SECTION_KINDS.find((x) => x === initialSection) ?? ""),
    [anonymous, setAnonymous] = useState(true),
    [files, setFiles] = useState<PortalInquiryAttachment[]>([]),
    [uploading, setUploading] = useState(false),
    [errors, setErrors] = useState({ company: "", subject: "", message: "" });
  const [q, setQ] = useState(""),
    [term, setTerm] = useState(""),
    [chosen, setChosen] = useState<{ id: string; name: string; bin: string } | null>(null),
    [focused, setFocused] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setTerm(q.trim()), 250);
    return () => clearTimeout(timer);
  }, [q]);
  const head = { [CATALOG_DOWNLOAD_CONTEXT_HEADER]: identity };
  const fixed = useQuery({
    queryKey: ["inquiry-company", identity, initialProfile],
    enabled: !!initialProfile,
    retry: false,
    queryFn: async ({ signal }) => {
      const p = recipientSchema.parse(
        await client.request("/v1/catalog/companies/" + initialProfile, { signal, headers: head }),
      );
      if (p.profileId !== initialProfile) throw Error("Profile mismatch");
      return { id: p.profileId, name: (locale === "en" ? p.nameEn : p.nameRu) || p.nameRu, bin: p.bin };
    },
  });
  const search = useQuery({
    queryKey: ["inquiry-company-search", identity, term],
    // `updateCombo`: список открывается при фокусе и без ввода (первые компании каталога).
    enabled: !initialProfile && !chosen && focused,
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
  const save = useSubmit(client, null, onSaved, onRefused);
  const locked = uploading || save.sending || save.uncertain;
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
        ? t("sectionInquiry", { section: sections(section) })
        : t("newManufacturer");
    void save.submit({
      counterparty: kind,
      ...(company ? { profileId: company.id } : {}),
      ...(section && !imbc ? { sectionKind: section } : {}),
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
  const open = !chosen && focused && q.trim() === term;
  const recipient = initialProfile ? (
    company ? (
      <div className="profile-recipient">
        <span className="text-xs text-slate-500">{t(imbc ? "relatedCompany" : "recipient")}</span>
        <div className="flex items-center gap-3 mt-2">
          <CompanyLogo name={company.name} />
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-slate-900">{company.name}</div>
            <div className="text-xs text-slate-500 mt-1 tabular-nums">{t("binValue", { bin: company.bin })}</div>
          </div>
        </div>
      </div>
    ) : (
      <p role={fixed.isError ? "alert" : "status"}>{t(fixed.isError ? "unavailable" : "loading")}</p>
    )
  ) : (
    <Field
      label={imbc ? t("optionalCompany") : t("manufacturer") + " *"}
      id="final-request-company"
    >
      <div className="relative">
        <input
          id="final-request-company"
          className={inputClass}
          disabled={locked}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls="final-request-company-options"
          aria-describedby="final-request-company-error"
          aria-invalid={errors.company ? true : undefined}
          value={chosen ? chosen.name : q}
          placeholder={t("companyPlaceholder")}
          onFocus={() => setFocused(true)}
          onBlur={(e) => {
            if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node | null)) setFocused(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && focused) {
              e.stopPropagation();
              setFocused(false);
            }
          }}
          onChange={(e) => {
            setChosen(null);
            setQ(e.target.value);
            clear("company");
          }}
          autoComplete="off"
        />
        {open ? (
          <div
            id="final-request-company-options"
            role="listbox"
            aria-label={t("companyPlaceholder")}
            className="absolute left-0 right-0 top-full mt-1.5 bg-white border border-border rounded-[10px] shadow-popover z-30 p-1.5 max-h-60 overflow-y-auto thin-scroll"
          >
            {search.isPending ? (
              <p className="text-xs text-slate-500 p-3" role="status">{t("loading")}</p>
            ) : search.isError ? (
              <p className="text-xs text-slate-500 p-3" role="alert">{t("loadError")}</p>
            ) : search.data?.items.length ? (
              search.data.items.map((p) => (
                <button
                  type="button"
                  role="option"
                  aria-label={nameOf(p)}
                  aria-selected={false}
                  key={p.profileId}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[7px] text-xs text-slate-700 hover:bg-slate-50 text-left cursor-pointer"
                  disabled={locked}
                  onClick={() => {
                    setChosen({ id: p.profileId, name: nameOf(p), bin: p.bin });
                    setQ("");
                    setFocused(false);
                    clear("company");
                  }}
                >
                  <CompanyLogo name={nameOf(p)} />
                  {/* Название и БИН — двумя строками с отступом, как в карточке выбранной компании. */}
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-slate-800 break-words">{nameOf(p)}</span>
                    <span className="block mt-0.5 text-slate-500 tabular-nums">{t("binValue", { bin: p.bin })}</span>
                  </span>
                </button>
              ))
            ) : (
              <p className="text-xs text-slate-500 p-3">{t("noCompanies")}</p>
            )}
          </div>
        ) : null}
      </div>
      {errorLine("company")}
    </Field>
  );
  return (
    <Panel
      open
      profile
      kind="request"
      title={t(imbc ? "newImbc" : "newManufacturer")}
      icon="chat-circle-text"
      dirty={!!(subject || body || files.length || chosen || q || section || !anonymous || uploading)}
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
          <Field label={t("subject") + " *"} id="final-request-subject">
            <input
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
                ...SECTION_KINDS.map((x) => ({ value: x, label: sections(x) })),
              ]}
              onChange={(v) => {
                if (!locked) setSection(v);
              }}
            />
          </Field>
        )}
        <Field label={t(imbc ? "body" : "question") + " *"} id="final-request-message">
          <textarea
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
          onBusy={setUploading}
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
