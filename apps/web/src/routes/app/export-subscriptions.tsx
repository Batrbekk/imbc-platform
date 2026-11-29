import type { ExportSubscriptionIdentity } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { ArrowLeftIcon, DownloadIcon } from "lucide-react";
import { useEffect } from "react";
import { Link, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { PageTitle } from "@/components/app/page-title";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  checkFile,
  downloadLink,
  inaccessibleFile,
  ownerKey,
  ownerScope,
  privateQuery,
  scopeDenied,
  subscriptionsPath,
} from "@/features/export-subscriptions/api";
import { ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
type Scope = ExportSubscriptionIdentity;
type Refresh = () => Promise<unknown>;
const blockKey = (scope: Scope) => ["personal-export-subscriptions", ...ownerKey(scope)] as const;

function Status({ message, retry, loaded }: { message: string; retry?: () => void; loaded?: boolean }) {
  const common = useTranslations("common");
  return (
    <Alert data-cabinet-result={loaded ? "catalog-subscriptions" : undefined}>
      <AlertDescription className="flex flex-wrap items-center gap-2">
        <span>{message}</span>
        {retry && (
          <Button variant="outline" size="sm" onClick={retry}>
            {common("retry")}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

export { ExportWorkspacePage as ExportSubscriptionsPage } from "@/features/portal-exports/workspace";

export function ExportSubscriptionFilePage() {
  const t = useTranslations("exportSubscriptions");
  const me = useMe({ revalidateSensitiveView: true });
  const checkingIdentity = me.fetchStatus !== "idle" || me.isPending;
  const scope = ownerScope(me.isSuccess && !checkingIdentity ? me.data : undefined);
  const parsed = z.uuid().safeParse(useParams().fileId);
  return (
    <section className="mx-auto max-w-xl space-y-4 print:hidden">
      <PageTitle title={t("fileTitle")} />
      <Link className={cn(buttonVariants({ variant: "outline" }))} to={subscriptionsPath}>
        <ArrowLeftIcon />
        {t("title")}
      </Link>
      <Card>
        <CardHeader>
          <CardTitle>
            <h1>{t("fileTitle")}</h1>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {!parsed.success ? (
            <Status message={t("unavailable")} />
          ) : scope ? (
            <OwnedFile
              key={JSON.stringify([...ownerKey(scope), parsed.data])}
              scope={scope}
              id={parsed.data}
              refresh={me.refetch}
            />
          ) : checkingIdentity ? (
            <p role="status">{t("loading")}</p>
          ) : (
            <Status message={t("forbidden")} />
          )}
        </CardContent>
      </Card>
    </section>
  );
}

function OwnedFile({ scope, id, refresh }: { scope: Scope; id: string; refresh: Refresh }) {
  const t = useTranslations("exportSubscriptions");
  const file = useQuery({
    ...privateQuery,
    queryKey: [...blockKey(scope), "file", id],
    queryFn: ({ signal }) => checkFile(scope, id, signal),
  });
  const denied = scopeDenied(file.error);
  const checkIdentity = denied || (file.error instanceof ApiError && file.error.status === 409);
  useEffect(() => {
    if (checkIdentity) void refresh();
  }, [checkIdentity, refresh]);
  if (file.fetchStatus !== "idle" || file.isPending) return <p role="status">{t("loading")}</p>;
  if (denied || inaccessibleFile(file.error)) return <Status message={t("unavailable")} />;
  if (file.isError || !file.data) return <Status message={t("fileError")} retry={() => void file.refetch()} />;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("fileDescription", { type: t(`formats.${file.data}`) })}</p>
      <a className={cn(buttonVariants())} href={downloadLink(scope, id)}>
        <DownloadIcon />
        {t("download")}
      </a>
    </div>
  );
}
