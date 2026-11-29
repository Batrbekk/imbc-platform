import { entry } from "./entry";
import type { SmeTaskItem } from "@imbc/contracts";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { Badge } from "@/portal/ui/badge";
import { Button, buttonClass } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
const tone = {
  initial_profile: "info",
  profile_changes: "warning",
  site_inspection: "success",
  agar_assessment: "violet",
  due_diligence: "neutral",
} as const;
export function TypeMark({ row }: { row: SmeTaskItem }) {
  const t = useTranslations("smeTasks");
  return <Badge tone={tone[row.kind]} label={t(row.kind)} />;
}
export function StateMark({ row }: { row: SmeTaskItem }) {
  const t = useTranslations("smeTasks");
  return (
    <Badge
      tone={
        row.status === "completed"
          ? "success"
          : row.status === "returned"
            ? "warning"
            : row.status === "in_progress"
              ? "info"
              : "neutral"
      }
      label={t(row.status === "free" ? "unassigned" : row.status)}
    />
  );
}
export function Primary({
  row,
  own,
  small,
  manager,
  compact = false,
  disabled,
  claim,
  details,
}: {
  row: SmeTaskItem;
  own: string;
  small: boolean;
  manager: boolean;
  compact?: boolean;
  disabled: boolean;
  claim: () => void;
  details: () => void;
}) {
  const t = useTranslations("smeTasks");
  if (!small && !row.closedAt) {
    if (manager)
      return <Button small label={t(row.owner ? "reassign" : "assign")} icon="user-plus" onClick={details} />;
    if (!row.owner)
      return <Button small data-fa="task-claim" label={t("claim")} icon="hand" onClick={claim} disabled={disabled} />;
    if (row.owner.id === own)
      return (
        <Link
          className={buttonClass({ small: true })}
          data-fa="task-open"
          to={entry(row)}
          state={{ from: "/reviews?tab=mine" }}
        >
          {t(compact ? "open" : "open_" + row.kind)}
          <Icon name="arrow-right" />
        </Link>
      );
  }
  return <Button small label={t("details")} icon="arrow-right" onClick={details} />;
}
