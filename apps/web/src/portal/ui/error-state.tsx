import type { ReactNode } from "react";
import { useTranslations } from "use-intl";

import { Button } from "./button";
import { EmptyState } from "./empty-state";

/** `F.errorState`: сообщение об ошибке загрузки и кнопка «Повторить». */
export function ErrorState({
  title,
  description = "",
  action = "retry",
  value = "",
  onRetry,
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: string;
  value?: string;
  onRetry: () => void;
}) {
  const t = useTranslations("portal.shell");
  return (
    <div className="error-retry" role="alert">
      <EmptyState
        icon="warning-circle"
        title={title ?? t("loadError")}
        subtitle={description}
        action={<Button label={t("retry")} icon="arrow-clockwise" data-fa={action} data-fv={value} onClick={onRetry} />}
      />
    </div>
  );
}
