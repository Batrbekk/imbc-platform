import {
  SECTION_KINDS,
  profileSubmitInputSchema,
  profileSubmitResultSchema,
  profileUnlockResultSchema,
  type OwnSectionsOverview,
  type ProfileSubmissionState,
  type ProfileSubmitInput,
  type ProfileUnlockInput,
} from "@imbc/contracts";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Button as PortalButton } from "@/portal/ui/button";
import { dismissToast, toast } from "@/portal/ui/toast-store";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";
import { api, ApiError } from "@/lib/api";
import { CurrentSubmissionRequirements } from "./current-requirements";
import { type MissingItem } from "./missing-label";
import { MissingBySection } from "./missing-list";
import { ProfileEditModeContext } from "./workspace-state";
import { SMALL_SCREEN_QUERY } from "@/portal/ui/use-small-screen";

type Action = { kind: "send"; request: ProfileSubmitInput } | { kind: "unlock"; request: ProfileUnlockInput };
const staleCodes = [
  "section_changed",
  "profile_locked",
  "assignment_changed",
  "operation_conflict",
  "profile_no_changes",
];
const evidenceCodes = [
  "profile_incomplete",
  "submission_requirements_changed",
  "submission_file_unavailable",
  "submission_graph_invalid",
  "file_content_unavailable",
  "file_content_corrupt",
];

/** A confirmation owns its viewed vector. Refetches never rewrite an in-flight or retryable request. */
export function SubmissionWorkflow({
  overview,
  state,
  stateError,
  reload,
  pendingEdits = false,
}: {
  overview: OwnSectionsOverview;
  state: ProfileSubmissionState | undefined;
  stateError: boolean;
  reload: () => Promise<void>;
  pendingEdits?: boolean;
}) {
  const t = useTranslations("profileSubmission");
  const workspace = useTranslations("manufacturerProfileWorkspace");
  const client = useQueryClient();
  const editMode = useContext(ProfileEditModeContext);
  // Keep the stale barrier through dialog dismissal and route remounts within this session.
  const reloadBarrierKey = ["profile", "submission-reload-required", overview.profileId] as const;
  const reloadBarrier = useQuery<boolean>({
    queryKey: reloadBarrierKey,
    queryFn: skipToken,
    initialData: false,
    gcTime: Infinity,
  });
  const requiresReread = reloadBarrier.data;
  const [reloadFailed, setReloadFailed] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const reasonsToast = useRef<number | null>(null);
  const [accurate, setAccurate] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [success, setSuccess] = useState<"sent" | "unlocked" | null>(null);
  const allAvailable = SECTION_KINDS.every((kind) =>
    overview.sections.some((section) => section.kind === kind && section.available && section.revisionId),
  );
  const active = state?.activeAssignmentId;
  const sendAllowed = Boolean(
    state && !requiresReread && !active && (state.profileStatus !== "verified" || state.hasUnsubmittedChanges),
  );
  const retryable = failure !== null && (!(failure instanceof ApiError) || failure.status >= 500);
  const needsReload = requiresReread;
  // MAN-41, MAN-42: what the saved sections still lack, shown before the confirmation instead of
  // only after a refusal. "Send" is available only at 100 %, so the confirmation waits for these.
  // All seven sections are required by the server (MAN-41).
  const knownMissing: MissingItem[] = overview.sections.flatMap((section) =>
    !section.available
      ? []
      : section.completeness.missing.map((item) => ({ kind: section.kind, path: item.path, code: item.code })),
  );

  const extraKinds = SECTION_KINDS.filter(kind => !overview.sections.some(s => s.kind === kind && s.revisionId && s.available));
  const blocked = !allAvailable || knownMissing.length > 0;
  const reasonsKey = JSON.stringify([overview.profileId, state?.profileStatus, active, knownMissing, extraKinds, t("missingTitle")]);
  function closeReasons() {
    if (reasonsToast.current !== null) dismissToast(reasonsToast.current);
    reasonsToast.current = null;
  }
  useEffect(() => closeReasons, [reasonsKey]);
  function explain() {
    closeReasons();
    reasonsToast.current = toast(t("incompleteTitle"), {
      type: "warning",
      description: t("errors.profile_incomplete"),
      details: { label: t("missingTitle"), content: <MissingBySection items={knownMissing} extraKinds={extraKinds} onNavigate={closeReasons} /> },
    });
  }

  function openSend() {
    if (busyRef.current || pendingEdits || knownMissing.length || window.matchMedia(SMALL_SCREEN_QUERY).matches || !sendAllowed || !allAvailable) return;
    const request = profileSubmitInputSchema.safeParse({
      operationKey: crypto.randomUUID(),
      accuracyConfirmed: true,
      expectedSections: overview.sections.map(({ kind, revisionId, editVersion }) => ({
        kind,
        revisionId,
        editVersion,
      })),
    });
    if (!request.success) {
      client.setQueryData(reloadBarrierKey, true);
      setFailure(new ApiError(409, "section_changed", ""));
      return;
    }
    setAccurate(false);
    setFailure(null);
    setSuccess(null);
    setAction({ kind: "send", request: request.data });
  }
  function openUnlock() {
    if (busyRef.current || pendingEdits || window.matchMedia(SMALL_SCREEN_QUERY).matches || requiresReread || !active) return;
    setFailure(null);
    setSuccess(null);
    setAction({ kind: "unlock", request: { operationKey: crypto.randomUUID(), expectedAssignmentId: active } });
  }
  async function reread() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setAction(null);
    setAccurate(false);
    setFailure(null);
    setSuccess(null);
    setReloadFailed(false);
    client.setQueryData(reloadBarrierKey, true);
    try {
      await reload();
      client.setQueryData(reloadBarrierKey, false);
    } catch {
      setReloadFailed(true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function confirm() {
    if (
      !action ||
      pendingEdits || window.matchMedia(SMALL_SCREEN_QUERY).matches ||
      busyRef.current ||
      requiresReread ||
      (action.kind === "send" && (!accurate || knownMissing.length > 0)) ||
      (failure && !retryable)
    )
      return;
    busyRef.current = true;
    setBusy(true);
    setFailure(null);
    try {
      if (action.kind === "send") {
        const result = profileSubmitResultSchema.parse(
          await api<unknown>("/v1/profiles/own/submit", { method: "POST", json: action.request }),
        );
        client.setQueryData(["profile", "submission"], {
          profileId: result.profileId,
          profileStatus: result.profileStatus,
          activeAssignmentId: result.assignmentId,
          hasUnsubmittedChanges: false,
        } satisfies ProfileSubmissionState);
        setSuccess("sent");
      } else {
        profileUnlockResultSchema.parse(
          await api<unknown>("/v1/profiles/own/unlock", { method: "POST", json: action.request }),
        );
        setSuccess("unlocked");
        // Unlocking is the request to change the profile: the published profile opens in edit mode (MAN-45).
        editMode?.setEditing(true);
      }
      setAction(null);
      setAccurate(false);
      await client.invalidateQueries({ queryKey: ["profile"] });
    } catch (error) {
      if (error instanceof ApiError && staleCodes.includes(error.code)) client.setQueryData(reloadBarrierKey, true);
      setFailure(error);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  function errorContent() {
    if (!failure && !requiresReread) return null;
    const code = failure instanceof ApiError ? failure.code : "network";
    const label =
      requiresReread || staleCodes.includes(code)
        ? "stale"
        : evidenceCodes.includes(code)
          ? code
          : code === "storage_unavailable"
            ? code
            : code === "forbidden" || code === "unauthorized"
              ? "forbidden"
              : retryable
                ? "network"
                : "failed";
    const missing = failure instanceof ApiError ? [...new Set(failure.submissionMissing.map((item) => item.kind))] : [];
    return (
      <Alert variant="destructive">
        <AlertDescription>
          <p>{t(`errors.${label}`)}</p>
          {reloadFailed && <p className="mt-2">{t("reloadError")}</p>}
          {(missing.length > 0 || (failure instanceof ApiError && failure.submissionRequirements.length > 0)) && (
            <SubmissionMissing failure={failure as ApiError} onNavigate={() => setAction(null)} />
          )}
          {needsReload && (
            <Button className="mt-3" variant="outline" disabled={busy} onClick={() => void reread()}>
              {t("reload")}
            </Button>
          )}
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <section id="submission" aria-label={t("actions")} className="space-y-3">
      {stateError && !requiresReread ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t("stateError")}
            <Button className="mt-2" variant="outline" disabled={busy} onClick={() => void reread()}>
              {t("reload")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <>
          {pendingEdits && <p className="text-xs text-muted-foreground">{workspace("localEdits")}</p>}
          <div className="mfr-submit-actions flex flex-wrap gap-3">
            {active ? (
              <Button variant="outline" className="button button--secondary" disabled={busy || pendingEdits || requiresReread} onClick={openUnlock}>
                {t("unlock")}
              </Button>
            ) : (
              <Button className="button button--primary" disabled={busy || pendingEdits || !sendAllowed} aria-disabled={blocked || undefined} aria-describedby={blocked ? "submission-blocked-hint" : undefined} onClick={blocked ? explain : openSend}>
                {/* P:576: «Отправить на проверку», у возвращённого профиля — «Отправить повторно»; значок paper-plane-tilt (PP:572). */}
                <Icon name="paper-plane-tilt" />
                {t(state?.profileStatus === "returned" ? "resubmit" : "send")}
              </Button>
            )}
          </div>
          {blocked && !active && <span id="submission-blocked-hint" className="sr-only">{t("errors.profile_incomplete")}</span>}
        </>
      )}
      {success && (
        <p role="status" className="text-sm text-primary">
          {t(success)}
        </p>
      )}
      {!action && errorContent()}
      {/* P:353 submit: портальная панель (ui.panel) вместо shadcn Dialog; недостающее по разделам и флажок точности. */}
      <Panel
        open={action !== null}
        title={t(action?.kind === "unlock" ? "unlockTitle" : "sendTitle")}
        icon={action?.kind === "unlock" ? "lock-simple-open" : "paper-plane-tilt"}
        kind={action?.kind === "unlock" ? "manufacturer-unlock" : "manufacturer-submit"}
        dirty={false}
        onClose={() => {
          if (!busyRef.current) setAction(null);
        }}
        footer={
          <>
            <PortalButton label={t("cancel")} disabled={busy} onClick={() => setAction(null)} />
            <PortalButton
              primary
              disabled={
                busy ||
                requiresReread ||
                (action?.kind === "send" && (!accurate || knownMissing.length > 0)) ||
                Boolean(failure && !retryable)
              }
              onClick={() => void confirm()}
              label={t(
                busy ? "processing" : retryable ? "retry" : action?.kind === "unlock" ? "confirmUnlock" : "confirmSend",
              )}
            />
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            {t(action?.kind === "unlock" ? "unlockDescription" : "sendDescription")}
          </p>
          {action?.kind === "send" && knownMissing.length > 0 && !failure && (
            <div className="mfr-notice mfr-notice-warning" role="status">
              <Icon name="warning" />
              <div className="min-w-0">
                <p className="mb-2">{t("missingBefore")}</p>
                <MissingBySection items={knownMissing} onNavigate={() => setAction(null)} />
              </div>
            </div>
          )}
          {action?.kind === "send" && (
            <label htmlFor="profile-accuracy" className="flex items-start gap-2 text-sm font-medium text-slate-900">
              <input
                type="checkbox"
                id="profile-accuracy"
                className="accent-primary"
                checked={accurate}
                disabled={busy}
                onChange={(event) => setAccurate(event.target.checked)}
              />
              <span>{t("accuracy")}</span>
            </label>
          )}
          {errorContent()}
        </div>
      </Panel>
    </section>
  );
}

function SubmissionMissing({ failure, onNavigate }: { failure: ApiError; onNavigate: () => void }) {
  const t = useTranslations("profileSubmission");
  const requirementKinds = (["documents", "certificates"] as const).filter((kind) =>
    failure.submissionRequirements.some((item) => item.kind === kind),
  );
  return (
    <div className="mt-3 space-y-3">
      <p>{t("missingHint")}</p>
      <MissingBySection
        items={failure.submissionMissing}
        onNavigate={onNavigate}
        extraKinds={requirementKinds}
        extra={(kind) =>
          (kind === "documents" || kind === "certificates") &&
          failure.submissionRequirements
            .filter((item) => item.kind === kind)
            .map((item, index) => <CurrentSubmissionRequirements key={index} kind={kind} ids={item.requiredTypeIds} />)
        }
      />
    </div>
  );
}
