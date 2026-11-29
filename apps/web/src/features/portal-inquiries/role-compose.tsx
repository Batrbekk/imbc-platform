import { useEffect, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { portalInquiryRecipientsSchema, type PortalInquiryAttachment, type PortalInquiryDetail } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { Field, inputClass } from "@/portal/ui/field";
import { Panel } from "@/portal/ui/panel";
import { Button } from "@/portal/ui/button";
import { Uploads } from "./files";
import { root, type Transport } from "./client";
import { useSubmit } from "./submit";

export function RoleCompose({
  role,
  identity,
  client,
  onClose,
  onSaved,
  onRefused,
}: {
  role: "expert" | "manufacturer";
  identity: string;
  client: Transport;
  onClose: () => void;
  onSaved: (v: PortalInquiryDetail) => void;
  onRefused: (e: unknown) => void;
}) {
  const t = useTranslations("portalInquiries"),
    staff = role === "expert";
  const form = staff ? "sme-newRequest-form" : "manufacturer-imbc-form",
    subjectId = staff ? "sme-subject" : "manufacturer-imbc-subject",
    bodyId = staff ? "sme-body" : "manufacturer-imbc-message";
  const [kind, setKind] = useState<"operator" | "manufacturer">("operator"),
    [text, setText] = useState(""),
    [term, setTerm] = useState(""),
    [chosen, choose] = useState<{ id: string; name: string } | null>(null);
  const [subject, setSubject] = useState(""),
    [body, setBody] = useState(""),
    [invalid, setInvalid] = useState(false),
    [files, setFiles] = useState<PortalInquiryAttachment[]>([]),
    [busy, setBusy] = useState(false);
  const save = useSubmit(client, null, onSaved, onRefused),
    locked = busy || save.sending || save.uncertain;
  useEffect(() => {
    const id = setTimeout(() => setTerm(text.trim()), 250);
    return () => clearTimeout(id);
  }, [text]);
  const lookup = useQuery({
    queryKey: ["inquiry-recipient", identity, kind, term],
    enabled: staff && !chosen && term.length > 0,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) =>
      portalInquiryRecipientsSchema.parse(
        await client.request(root + "/recipients?" + new URLSearchParams({ kind, q: term }), { signal }),
      ),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy || save.sending) return;
    setInvalid(true);
    if (!save.uncertain && (!subject.trim() || !body.trim() || (staff && !chosen))) return;
    void save.submit({
      counterparty: staff ? kind : "imbc",
      ...(staff && chosen
        ? kind === "operator"
          ? { operatorOrganizationId: chosen.id }
          : { profileId: chosen.id }
        : {}),
      subject: subject.trim(),
      body: body.trim(),
      anonymous: false,
      attachmentIds: files.map((x) => x.id),
    });
  };
  const error = (id: string, missing: boolean) => (
    <p className="text-xs text-red-700" id={id + "-error"} data-field-error="" role="alert">
      {invalid && missing ? t("invalid") : ""}
    </p>
  );
  return (
    <Panel
      open
      title={t(staff ? "staffNew" : "newImbc")}
      kind={staff ? "sme-newRequest" : "manufacturer-imbc"}
      icon="envelope-simple"
      onClose={onClose}
      footer={
        <>
          <Button label={t(staff ? "cancel" : "close")} data-fa="close-panel" />
          <button
            type="submit"
            className="button button--primary"
            form={form}
            id={staff ? "sme-submit" : "manufacturer-imbc-submit"}
            disabled={busy || save.sending}
          >
            {t(save.uncertain ? "retrySame" : staff ? "send" : "sendInquiry")}
          </button>
        </>
      }
    >
      <form
        id={form}
        className={staff ? "sme-form" : "space-y-4"}
        noValidate
        onSubmit={submit}
        aria-busy={busy || save.sending || undefined}
      >
        {staff && (
          <>
            <fieldset disabled={locked}>
              <legend>{t("counterparty")}</legend>
              <div className="sme-radio">
                {(["operator", "manufacturer"] as const).map((k) => (
                  <label key={k}>
                    <input
                      type="radio"
                      name="recipient"
                      value={k}
                      checked={kind === k}
                      onChange={() => {
                        setKind(k);
                        choose(null);
                        setText("");
                        setTerm("");
                      }}
                    />
                    {t(k)}
                  </label>
                ))}
              </div>
            </fieldset>
            <div data-mode={kind}>
              <Field id="sme-company" label={t("organisation")}>
                <input
                  id="sme-company"
                  className={inputClass}
                  type="text"
                  autoComplete="off"
                  disabled={locked}
                  value={text}
                  maxLength={100}
                  aria-invalid={invalid && !chosen}
                  onChange={(e) => {
                    setText(e.target.value);
                    choose(null);
                  }}
                />
                {!chosen && term && term === text.trim() && (
                  <div role="listbox" aria-label={t("organisation")} className="choice-options">
                    {lookup.isPending ? (
                      <span role="status">{t("loading")}</span>
                    ) : lookup.isError ? (
                      <span role="alert">{t("loadError")}</span>
                    ) : lookup.data?.items.length ? (
                      lookup.data.items.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          role="option"
                          aria-selected={false}
                          onClick={() => {
                            choose(r);
                            setText(r.name);
                          }}
                        >
                          {r.name}
                        </button>
                      ))
                    ) : (
                      <span>{t("none")}</span>
                    )}
                  </div>
                )}
                {error("sme-company", !chosen)}
              </Field>
            </div>
          </>
        )}
        <Field id={subjectId} label={t("subject")}>
          <input
            id={subjectId}
            name="subject"
            type="text"
            autoFocus
            className={inputClass}
            maxLength={staff ? 180 : 160}
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            aria-required="true"
            aria-invalid={invalid && !subject.trim()}
            aria-describedby={subjectId + "-error"}
            disabled={locked}
          />
          {error(subjectId, !subject.trim())}
        </Field>
        <Field id={bodyId} label={t("body")}>
          <textarea
            id={bodyId}
            name={staff ? "body" : "message"}
            rows={4}
            maxLength={staff ? 20000 : 4000}
            className="form-textarea w-full px-3 py-2 rounded-[8px] border border-border text-[13px]"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            aria-required="true"
            aria-invalid={invalid && !body.trim()}
            aria-describedby={bodyId + "-error"}
            disabled={locked}
          />
          {error(bodyId, !body.trim())}
        </Field>
        <Uploads
          variant="field"
          client={client}
          files={files}
          change={setFiles}
          busy={busy}
          onBusy={setBusy}
          id={staff ? "sme-attachments" : "manufacturer-imbc-files"}
          locked={save.sending || save.uncertain}
        />
        {save.failed && (
          <p role="alert" className="sme-error">
            {t("writeError")}
          </p>
        )}
      </form>
    </Panel>
  );
}
