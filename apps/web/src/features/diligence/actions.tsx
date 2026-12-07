import type { DiligenceRead } from "@imbc/contracts";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { runDiligence } from "./api";
import { DiligenceEditor } from "./editor";
import { DiligenceFailure } from "./feedback";

/** Mounted only for an SME. Directors never mount mutation handlers or upload queries. */
export function DiligenceActions({
  data,
  actorId,
  canRun,
  changed,
  blocked,
  authorityLost,
  editorOpen,
}: {
  data: DiligenceRead;
  actorId: string;
  canRun: boolean;
  changed: (data: DiligenceRead) => void;
  blocked: boolean;
  authorityLost: (error: unknown) => void;
  editorOpen: (open: boolean) => void;
}) {
  const t = useTranslations("diligence");
  const [mode, setMode] = useState<"override" | "enhanced" | null>(null),
    [running, setRunning] = useState(false),
    [failure, setFailure] = useState<unknown>(null),
    [saved, setSaved] = useState(false);
  const overrideRef = useRef<HTMLButtonElement>(null),
    enhancedRef = useRef<HTMLButtonElement>(null);
  async function run() {
    if (blocked || running || data.lastRun?.state === "waiting") return;
    setRunning(true);
    setFailure(null);
    setSaved(false);
    try {
      changed(await runDiligence(data.profileId));
    } catch (error) {
      setFailure(error);
      authorityLost(error);
    } finally {
      setRunning(false);
    }
  }
  return (
    <section className="imbc-card sme-block" aria-label={t("actions")}>
      <header>
        <h2 className="section-title">{t("actions")}</h2>
      </header>
      <div className="sme-buttons dd-actions">
        {canRun && (
          <button
            type="button"
            className={buttonClass()}
            disabled={blocked || running || data.lastRun?.state === "waiting"}
            onClick={() => void run()}
          >
            <Icon name="arrow-clockwise" />
            <span>{running ? t("requesting") : t("rerun")}</span>
          </button>
        )}
        <button
          ref={overrideRef}
          type="button"
          className={buttonClass({ primary: true })}
          disabled={blocked || running}
          onClick={() => {
            setMode("override");
            editorOpen(true);
            setSaved(false);
          }}
        >
          <Icon name="seal-check" />
          <span>{t("overrideTitle")}</span>
        </button>
        <button
          ref={enhancedRef}
          type="button"
          className={buttonClass()}
          disabled={blocked || running || data.record === null}
          onClick={() => {
            setMode("enhanced");
            editorOpen(true);
            setSaved(false);
          }}
        >
          <Icon name="magnifying-glass-plus" />
          <span>{t("editEnhanced")}</span>
        </button>
      </div>
      {saved && (
        <p role="status" className="sme-empty">
          {t("saved")}
        </p>
      )}
      {failure !== null && <DiligenceFailure error={failure} />}
      {mode && (
        <DiligenceEditor
          key={mode}
          initial={data}
          actorId={actorId}
          mode={mode}
          authorityLost={authorityLost}
          finalFocus={mode === "override" ? overrideRef : enhancedRef}
          close={() => {
            setMode(null);
            editorOpen(false);
          }}
          saved={(next) => {
            changed(next);
            setMode(null);
            editorOpen(false);
            setSaved(true);
          }}
        />
      )}
    </section>
  );
}
