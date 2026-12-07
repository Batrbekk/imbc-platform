import type { PortalDiligencePublication } from "@imbc/contracts";
import { useTranslations } from "use-intl";
import { Button } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";
import { Feedback } from "./card";
import { usePreview, type Client } from "./client";
import { ReportBody } from "./report";
import { useWrite } from "./write";

/**
 * «Опубликовать версию отчёта». Owner 06.12.2026: the specialist does not type any value; the window shows the version
 * the server builds from the Adata source, as «Отчёт Due Diligence (Adata)» of the approved design, and publishes
 * exactly that source version (`sourceVersion` of the preview). The server refuses typed values (GEN-08).
 */
export function PublishPanel({
  client,
  profile,
  company,
  close,
  saved,
}: {
  client: Client;
  profile: string;
  company: string;
  close: () => void;
  saved: () => void;
}) {
  const t = useTranslations("portalDiligence"),
    preview = usePreview(client, profile),
    data = preview.isError ? undefined : preview.data;
  const write = useWrite((body: PortalDiligencePublication, key) => client.publish(profile, body, key), saved);
  return (
    <Panel
      open
      title={t("publish")}
      eyebrow={company}
      icon="shield-check"
      kind="diligence-report"
      dirty={false}
      onClose={close}
      footer={
        <>
          <Button label={t("cancel")} data-fa="close-panel" />
          <Button
            label={t("publish")}
            primary
            data-fa="diligence-publish"
            disabled={!data || write.saving || write.locked}
            onClick={() => data && void write.submit({ expectedSourceVersion: data.sourceVersion })}
          />
        </>
      }
    >
      {data ? (
        <ReportBody
          report={data.report}
          context={write.error ? <p role="alert" className="adata-note">{t(write.error)}</p> : undefined}
        />
      ) : (
        <div className="adata-page">
          <Feedback retry={preview.isError ? () => void preview.refetch() : undefined} />
        </div>
      )}
    </Panel>
  );
}
