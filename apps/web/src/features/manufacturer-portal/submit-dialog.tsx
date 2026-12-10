import {
  SECTION_KINDS,
  profileSubmitInputSchema,
  profileSubmitResultSchema,
  type OwnSectionsOverview,
  type ProfileSubmitInput,
  type SectionKind,
} from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";
import { sectionPath } from "@/features/profile/profile-data";
import { api, ApiError } from "@/lib/api";
import { Button, buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";
import { toast } from "@/portal/ui/toast-store";

/** Same refusal groups as the profile's own submission (`features/profile/submission-workflow.tsx`). */
const STALE = ["section_changed", "profile_locked", "assignment_changed", "operation_conflict"];
const EVIDENCE = [
  "profile_incomplete",
  "submission_requirements_changed",
  "submission_file_unavailable",
  "submission_graph_invalid",
  "file_content_unavailable",
  "file_content_corrupt",
];

type Step = { kind: "missing"; sections: SectionKind[]; counts: Partial<Record<SectionKind, number>> } | { kind: "confirm"; request: ProfileSubmitInput };

/**
 * MAN-41, MAN-42 (prototype `js/roles/manufacturer.js` `submit`): «Отправить на проверку IMBC» on the Overview opens the
 * window right here. Required sections still incomplete → «Заполните обязательные разделы» with a link per section;
 * otherwise the confirmation with «Подтверждаю точность сведений», «Отмена / Отправить». Sends through the same
 * `POST /v1/profiles/own/submit` as the profile page; the server still decides (GEN-08).
 */
export function OverviewSubmit({
  sections,
  resubmit,
  publicVersion,
}: {
  sections: OwnSectionsOverview;
  resubmit: boolean;
  publicVersion: boolean;
}) {
  const t = useTranslations("manufacturerPortal.submission"),
    portal = useTranslations("manufacturerPortal"),
    labels = useTranslations("profileEditor.sections"),
    errors = useTranslations("profileSubmission.errors"),
    client = useQueryClient();
  const format = useFormat();
  const [step, setStep] = useState<Step | null>(null);
  const [accurate, setAccurate] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [failure, setFailure] = useState<unknown>(null);
  const title = portal(resubmit ? "resubmit" : "submitTitle");
  const retryable = failure !== null && (!(failure instanceof ApiError) || failure.status >= 500);

  function open() {
    if (busyRef.current) return;
    // MAN-41: the server requires completeness in all seven sections, including production.
    const missing = SECTION_KINDS.filter((kind) => {
      const row = sections.sections.find((x) => x.kind === kind);
      return !row || !row.available || !row.revisionId || row.completeness.percent < 100;
    });
    setFailure(null);
    setAccurate(false);
    if (missing.length) return setStep({ kind: "missing", sections: missing, counts: Object.fromEntries(
      sections.sections.filter(row => row.available).map(row => [row.kind, new Set(row.completeness.missing.map(item => item.path)).size])
    ) });
    const request = profileSubmitInputSchema.safeParse({
      operationKey: crypto.randomUUID(),
      accuracyConfirmed: true,
      expectedSections: sections.sections.map(({ kind, revisionId, editVersion }) => ({ kind, revisionId, editVersion })),
    });
    if (!request.success) {
      // A section changed under the open page: reread before a new confirmation (stale, as on the profile page).
      void client.invalidateQueries({ queryKey: ["profile"] });
      return toast(errors("stale"), { type: "error" });
    }
    setStep({ kind: "confirm", request: request.data });
  }

  async function send() {
    if (step?.kind !== "confirm" || !accurate || busyRef.current || (failure && !retryable)) return;
    busyRef.current = true;
    setBusy(true);
    setFailure(null);
    try {
      profileSubmitResultSchema.parse(
        await api<unknown>("/v1/profiles/own/submit", { method: "POST", json: step.request }),
      );
      setStep(null);
      toast(t("submitted"));
      await client.invalidateQueries({ queryKey: ["profile"] });
    } catch (error) {
      if (error instanceof ApiError && error.code === "profile_no_changes") {
        // Prototype: «Сохраните правки в разделе перед отправкой» as an info toast, no window.
        setStep(null);
        toast(t("noChanges"), { type: "info" });
      } else if (error instanceof ApiError && error.code === "profile_incomplete" && error.submissionMissing.length) {
        setStep({ kind: "missing", sections: [...new Set(error.submissionMissing.map((x) => x.kind))], counts: Object.fromEntries(SECTION_KINDS.map(kind => [kind, new Set(error.submissionMissing.filter(x => x.kind === kind).map(x => x.path)).size])) });
      } else {
        setFailure(error);
      }
      if (error instanceof ApiError && error.status < 500) void client.invalidateQueries({ queryKey: ["profile"] });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const code = failure instanceof ApiError ? failure.code : "network";
  const errorKey = STALE.includes(code)
    ? "stale"
    : EVIDENCE.includes(code) || code === "storage_unavailable"
      ? code
      : code === "forbidden" || code === "unauthorized"
        ? "forbidden"
        : retryable
          ? "network"
          : "failed";
  const close = () => {
    if (!busyRef.current) setStep(null);
  };
  return (
    <>
      <Button
        primary
        icon="paper-plane-tilt"
        label={title}
        data-fa="manufacturer-submit"
        onClick={open}
      />
      <Panel
        open={step?.kind === "missing"}
        title={t("missingTitle")}
        icon="clipboard-text"
        kind="manufacturer-missing"
        dirty={false}
        onClose={close}
        footer={<Button data-fa="close-panel" label={t("close")} />}
      >
        <div className="space-y-3">
          <p className="text-sm text-slate-600">{t("missingDescription")}</p>
          <div className="flex flex-wrap gap-2">
            {step?.kind === "missing" &&
              step.sections.map((kind) => (
                <Link
                  key={kind}
                  className={buttonClass({ small: true })}
                  data-fa="manufacturer-missing-section"
                  to={sectionPath(kind)}
                  onClick={() => setStep(null)}
                >
                  <span>{labels(kind)}{step.counts[kind] ? ` (${format.number(step.counts[kind]!)})` : ""}</span>
                  <Icon name="arrow-right" />
                </Link>
              ))}
          </div>
        </div>
      </Panel>
      <Panel
        open={step?.kind === "confirm"}
        title={title}
        icon="paper-plane-tilt"
        kind="manufacturer-submit"
        dirty={false}
        onClose={close}
        footer={
          <>
            <Button data-fa="close-panel" disabled={busy} label={t("cancel")} />
            <button
              type="submit"
              form="manufacturer-submit-form"
              className={buttonClass({ primary: true })}
              disabled={busy || Boolean(failure && !retryable)}
              aria-busy={busy || undefined}
            >
              {t(retryable ? "retry" : "submit")}
            </button>
          </>
        }
      >
        <form
          id="manufacturer-submit-form"
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <p className="text-sm text-slate-600">{t(publicVersion ? "changesDescription" : "profileDescription")}</p>
          <label htmlFor="manufacturer-accuracy" className="flex items-start gap-2 text-sm font-medium text-slate-900">
            <input
              type="checkbox"
              id="manufacturer-accuracy"
              name="accuracy"
              required
              className="accent-primary"
              checked={accurate}
              disabled={busy}
              onChange={(event) => setAccurate(event.target.checked)}
            />
            <span>{t("accuracy")}</span>
          </label>
          {failure !== null && (
            <p role="alert" className="text-sm text-red-700">
              {errors(errorKey)}
            </p>
          )}
        </form>
      </Panel>
    </>
  );
}
