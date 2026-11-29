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
    [invalid, setInvalid] = useState(false);
  const [q, setQ] = useState(""),
    [term, setTerm] = useState(""),
    [chosen, setChosen] = useState<{ id: string; name: string; bin: string } | null>(null);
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
    enabled: !initialProfile && !chosen && term.length > 0,
    retry: false,
    queryFn: async ({ signal }) =>
      catalogPublicPageSchema.parse(
        await client.request("/v1/catalog/search?" + new URLSearchParams({ q: term, page: "1", pageSize: "20" }), {
          signal,
          headers: head,
        }),
      ),
  });
  const company = initialProfile ? fixed.data : chosen;
  const save = useSubmit(client, null, onSaved, onRefused);
  const locked = uploading || save.sending || save.uncertain;
  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (uploading || save.sending) return;
    if (
      !save.uncertain &&
      (!body.trim() || (imbc && !subject.trim()) || ((!imbc || !!initialProfile || !!q.trim()) && !company))
    ) {
      setInvalid(true);
      return;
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
  const recipient = company ? (
    <div className="profile-recipient">
      <span className="text-xs text-slate-500">{t(imbc ? "relatedCompany" : "counterparty")}</span>
      <div className="flex items-center gap-3 mt-2">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-slate-900">{company.name}</div>
          <div className="text-xs text-slate-500 mt-1 tabular-nums">{company.bin}</div>
        </div>
      </div>
      {!initialProfile ? (
        <button
          type="button"
          className="filter-reset"
          disabled={locked}
          onClick={() => {
            setChosen(null);
            setQ("");
          }}
        >
          {t("searchCompany")}
        </button>
      ) : null}
    </div>
  ) : initialProfile ? (
    <p role={fixed.isError ? "alert" : "status"}>{t(fixed.isError ? "unavailable" : "loading")}</p>
  ) : (
    <Field label={t(imbc ? "optionalCompany" : "manufacturer") + (imbc ? "" : " *")} id="final-request-company">
      <div className="relative">
        <input
          id="final-request-company"
          className={inputClass}
          disabled={locked}
          value={q}
          placeholder={t("searchCompany")}
          onChange={(e) => {
            setQ(e.target.value);
            setInvalid(false);
          }}
          autoComplete="off"
        />
        {q.trim() && q.trim() === term ? (
          <div className="choice-options" role="listbox" aria-label={t("searchCompany")}>
            {search.isPending ? (
              <p role="status">{t("loading")}</p>
            ) : search.isError ? (
              <p role="alert">{t("loadError")}</p>
            ) : search.data?.items.length ? (
              search.data.items.map((p) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  key={p.profileId}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[7px] text-xs text-slate-700 hover:bg-slate-50 text-left cursor-pointer"
                  disabled={locked}
                  onClick={() => {
                    setChosen({
                      id: p.profileId,
                      name: (locale === "en" ? p.nameEn : p.nameRu) || p.nameRu,
                      bin: p.bin,
                    });
                    setQ("");
                    setInvalid(false);
                  }}
                >
                  {(locale === "en" ? p.nameEn : p.nameRu) || p.nameRu}
                </button>
              ))
            ) : (
              <p>{t("noCompanies")}</p>
            )}
          </div>
        ) : null}
      </div>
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
              value={subject}
              placeholder={t("brief")}
              onChange={(e) => setSubject(e.target.value)}
            />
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
            placeholder={t("bodyHint")}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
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
            <p className="text-xs text-slate-500 leading-relaxed mt-2">{t("privacyHint")}</p>
          </div>
        )}
        <Uploads
          client={client}
          files={files}
          change={setFiles}
          busy={uploading}
          onBusy={setUploading}
          id="request-files"
          locked={save.sending || save.uncertain}
        />
        <p className="text-xs text-slate-500 leading-relaxed">{t("threadHint")}</p>
        <p className="conversation-error" role="alert">
          {invalid
            ? t((!imbc || q.trim()) && !company ? "chooseCompany" : "invalid")
            : save.failed
              ? t("writeError")
              : ""}
        </p>
      </form>
    </Panel>
  );
}
