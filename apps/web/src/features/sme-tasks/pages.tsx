import { catalogDownloadContext } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { PageTitle } from "@/components/app/page-title";
import { useSmeActor } from "./client";
import { QueueWorkspace } from "./queue";
import { SmeOverview } from "./overview";
function Screen({ overview = false, manager = false }: { overview?: boolean; manager?: boolean }) {
  const t = useTranslations("smeTasks"),
    c = useTranslations("common"),
    m = useSmeActor(manager);
  if (!m)
    return (
      <>
        <PageTitle title={t(overview ? "lead.overview" : "queue")} />
        {m === null ? <p role="alert">{t("authority")}</p> : <p role="status">{c("loading")}</p>}
      </>
    );
  const key = catalogDownloadContext(m.user);
  return overview ? <SmeOverview key={key} me={m} /> : <QueueWorkspace key={key} me={m} manager={manager} />;
}
export const SmeTasksPage = () => <Screen />;
export const SmeOverviewPage = () => <Screen overview />;
export const SmeAssignmentsPage = () => <Screen manager />;
