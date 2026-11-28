import { type RefObject, useEffect } from "react";
import { useTranslations } from "use-intl";

import { Button } from "./button";

/**
 * `#discard-confirmation` из `F.closePanel`: второе окно рядом с панелью. Фокус — на первой кнопке;
 * «Отменить изменения» — опасная. Escape («продолжить редактирование») обрабатывает панель.
 */
export function DiscardConfirmation({
  rootRef,
  onKeep,
  onDiscard,
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  const t = useTranslations("portal.ui");
  useEffect(() => rootRef.current?.querySelector("button")?.focus({ preventScroll: true }), [rootRef]);
  return (
    <div id="discard-confirmation" className="final-backdrop" ref={rootRef}>
      <section
        className="dialog final-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="discard-title"
        aria-describedby="discard-description"
      >
        <header className="px-6 py-4 border-b border-border">
          <h2 id="discard-title" className="font-heading text-xl font-bold">
            {t("discardTitle")}
          </h2>
        </header>
        <div className="px-6 py-5">
          <p id="discard-description" className="text-sm text-slate-600">
            {t("discardDescription")}
          </p>
        </div>
        <footer className="px-6 py-4 border-t border-border flex flex-wrap justify-end gap-3">
          <Button label={t("keepEditing")} data-fa="keep-editing" onClick={onKeep} />
          <Button label={t("discardChanges")} danger data-fa="discard-panel" onClick={onDiscard} />
        </footer>
      </section>
    </div>
  );
}
