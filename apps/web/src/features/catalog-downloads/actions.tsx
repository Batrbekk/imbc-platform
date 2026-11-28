import { can, CATALOG_DOWNLOAD_CONTEXT_HEADER, catalogDownloadContext, catalogFilterSchema } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { UNSAFE_DataRouterContext, useNavigation } from "react-router";
import { useTranslations } from "use-intl";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Me } from "@/lib/session";

import { Icon } from "@/portal/ui/icon";

import { catalogSessionProof, staleCatalogSession } from "./session-proof";

type Format = "pdf" | "csv" | "xlsx";
type Kind = "catalog" | "company";
type Failure = "notAvailable" | "failed";
/** Итог `start`: файл сохранён, отказ без доступа, сбой либо результат устарел (сменились фильтры, учётная запись, маршрут). */
export type DownloadResult = "saved" | "failed" | "notAvailable" | "stale";
const media: Record<Format, string> = {
  pdf: "application/pdf",
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

function scopeFor(me: Me | undefined, kind: Kind) {
  if (!me?.gates.mfa || !me.gates.responsibility || me.gates.initialNdaRequired) return null;
  const { role, organizationType } = me.user;
  if (kind === "company") {
    // OPR-13 is the visible, role-shaped public card, without notes or internal records.
    if (
      (role !== "operator" && role !== "observer") ||
      organizationType !== role ||
      can(role, "catalog.search") !== "visible"
    )
      return null;
  } else if (role === "operator") {
    if (
      organizationType !== "operator" ||
      can(role, "catalog.export") !== "visible" ||
      can(role, "catalog.search") !== "visible"
    )
      return null;
  } else if (
    (role !== "expert" && role !== "director") ||
    organizationType !== "imbc" ||
    can(role, "catalog.export") !== "all" ||
    can(role, "catalog.search") !== "all" ||
    can(role, "profile.read") !== "all"
  ) {
    return null;
  }
  return catalogDownloadContext(me.user);
}

function saveFile(response: Response, blob: Blob, kind: Kind, format: Format) {
  if (!blob.size) throw Error("Empty download");
  const stem = kind === "company" ? "company" : "manufacturers";
  // These two trusted filename conventions contain only ASCII and no path. Ignore anything else.
  const header = response.headers.get("content-disposition") ?? "";
  const candidate = /^attachment\s*;\s*filename="([a-z0-9.-]+)"/i.exec(header)?.[1];
  const expected =
    kind === "company" ? /^company-\d{12}\.pdf$/ : new RegExp(`^manufacturers-\\d{4}-\\d{2}-\\d{2}\\.${format}$`);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = candidate && expected.test(candidate) ? candidate : `${stem}.${format}`;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

type Operation = { key: string; controller: AbortController };

/** Скачивание каталога и PDF карточки: сеанс, заголовок контекста, отмена при смене условий (OPR-13, OPR-14). */
// Хук живёт рядом с логикой скачивания и с `CatalogDownloadAction` (одно место для проверок сеанса), поэтому вместе с компонентом.
// eslint-disable-next-line react-refresh/only-export-components
export function useCatalogDownload(
  me: Me | undefined,
  kind: Kind,
  target: string,
  ready: boolean,
  onCardUnavailable?: () => void,
) {
  const client = useQueryClient();
  const router = useContext(UNSAFE_DataRouterContext)?.router;
  const navigation = useNavigation();
  const scope = scopeFor(me, kind);
  const key = scope && JSON.stringify([kind, scope, target]);
  const available = ready && Boolean(key) && navigation.state === "idle";
  const live = useRef<string | null>(null);
  const running = useRef<Operation | null>(null);
  const [pending, setPending] = useState<Operation | null>(null);
  const [error, setError] = useState<{ key: string; failure: Failure } | null>(null);
  const failure = error?.key === key ? error.failure : null;
  useLayoutEffect(() => {
    live.current = available ? key : null;
    return () => {
      live.current = null;
      running.current?.controller.abort();
      running.current = null;
    };
  }, [available, key]);

  async function start(format: Format): Promise<DownloadResult> {
    if (!key || !scope || live.current !== key || running.current || failure === "notAvailable") return "stale";
    // Router publishes pending navigation before React commits the lazy destination. Fence both moments.
    const locationKey = router?.state.location.key;
    const routeCurrent = () =>
      !router || (router.state.navigation.state === "idle" && router.state.location.key === locationKey);
    if (!routeCurrent()) return "stale";
    const cache = client.getQueryCache();
    const proof = catalogSessionProof(client, scope);
    if (!proof) return "stale";

    const operation = { key, controller: new AbortController() };
    running.current = operation;
    setPending(operation);
    setError(null);
    const signal = operation.controller.signal;
    const current = () =>
      live.current === key && running.current === operation && !signal.aborted && routeCurrent() && proof.current();
    const unsubscribe = cache.subscribe((event) => {
      if (event.query === proof.query && !proof.current()) operation.controller.abort();
    });
    const unsubscribeRoute = router?.subscribe(() => {
      if (!routeCurrent()) operation.controller.abort();
    });
    try {
      const headers = { accept: media[format], [CATALOG_DOWNLOAD_CONTEXT_HEADER]: scope };
      const common = { cache: "no-store", credentials: "same-origin", redirect: "error", signal } as const;
      const response =
        kind === "company"
          ? await fetch(`/api/v1/catalog/companies/${encodeURIComponent(target)}/pdf`, { ...common, headers })
          : await fetch("/api/v1/catalog/exports", {
              ...common,
              method: "POST",
              headers: { ...headers, "content-type": "application/json" },
              body: JSON.stringify({
                format,
                filters: catalogFilterSchema.parse(Object.fromEntries(new URLSearchParams(target))),
              }),
            });
      if (!current()) return "stale";
      if (response.status === 401 || response.status === 409) {
        const problem = response.status === 409
          ? (await response.json().catch(() => null)) as { code?: unknown } | null
          : null;
        if (!current()) return "stale";
        if (staleCatalogSession(response.status, problem?.code)) {
          proof.refuse(true);
          return "stale";
        }
      }
      if (kind === "company" && (response.status === 403 || response.status === 404) && onCardUnavailable) {
        onCardUnavailable();
        return "notAvailable";
      }
      if ([401, 403, 404, 409].includes(response.status)) {
        setError({ key, failure: "notAvailable" });
        return "notAvailable";
      }
      if (
        !response.ok ||
        response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== media[format] ||
        !/^attachment(?:\s*;|$)/i.test(response.headers.get("content-disposition") ?? "")
      )
        throw Error("Invalid download response");
      const blob = await response.blob();
      if (!current()) return "stale";
      saveFile(response, blob, kind, format);
      return "saved";
    } catch {
      if (!current()) return "stale";
      setError({ key, failure: "failed" });
      return "failed";
    } finally {
      unsubscribe();
      unsubscribeRoute?.();
      if (running.current === operation) running.current = null;
      setPending((value) => (value === operation ? null : value));
    }
  }

  return {
    visible: Boolean(scope),
    busy: !!(available && pending?.key === key && !pending.controller.signal.aborted),
    disabled: !available || failure === "notAvailable",
    failure,
    start,
  };
}

/**
 * `menu` — прежний вид (кнопка shadcn; выпадающий список форматов в каталоге); `profile` и `profileCompact` —
 * кнопка `profile-primary` шапки профиля компании и её липкой панели (`profileHeaderAction` прототипа:
 * значок `file-pdf`, `data-fa="profile-pdf-download"`). В каталоге выгрузку открывает `CatalogueExportButton`,
 * а не `kind="catalog"`.
 */
export type DownloadAppearance = "menu" | "profile" | "profileCompact";

/** Результат `useCatalogDownload`: его можно передать нескольким кнопкам, чтобы страница вела одно скачивание. */
export type CatalogDownload = ReturnType<typeof useCatalogDownload>;

export function CatalogDownloadAction({
  me,
  ready,
  target,
  kind,
  onCardUnavailable,
  appearance = "menu",
}: {
  me?: Me;
  ready: boolean;
  target: string;
  kind: Kind;
  onCardUnavailable?: () => void;
  appearance?: DownloadAppearance;
}) {
  const download = useCatalogDownload(me, kind, target, ready, onCardUnavailable);
  return <CatalogDownloadControl download={download} target={target} kind={kind} appearance={appearance} />;
}

/**
 * Кнопка и сообщения по готовому `download`. `messages={false}` прячет «Подготавливаем…» и ошибку: страница с двумя
 * кнопками (шапка и липкая панель профиля) показывает их один раз, у той, что сейчас на виду.
 */
export function CatalogDownloadControl({
  download,
  target,
  kind,
  appearance = "menu",
  messages = true,
}: {
  download: CatalogDownload;
  target: string;
  kind: Kind;
  appearance?: DownloadAppearance;
  messages?: boolean;
}) {
  const t = useTranslations("catalogDownload");
  const company = useTranslations("portal.company");
  if (!download.visible) return null;
  const disabled = download.disabled || download.busy;
  const compact = appearance === "profileCompact";
  return (
    <div className="flex flex-col items-start gap-1" data-profile-download={compact ? "compact" : undefined}>
      {kind === "catalog" ? (
        <DropdownMenu>
          <DropdownMenuTrigger disabled={disabled} render={<Button type="button" variant="outline" />}>
            <DownloadIcon aria-hidden="true" />
            {t("catalog")}
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onClick={() => void download.start("csv")}>{t("csv")}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => void download.start("xlsx")}>{t("xlsx")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : appearance === "menu" ? (
        <Button type="button" variant="outline" disabled={disabled} onClick={() => void download.start("pdf")}>
          <DownloadIcon aria-hidden="true" />
          {t("pdf")}
        </Button>
      ) : (
        <button
          type="button"
          className={compact ? "profile-primary profile-sticky-request" : "profile-primary"}
          data-fa="profile-pdf-download"
          data-fv={target}
          disabled={disabled}
          onClick={() => void download.start("pdf")}
        >
          <Icon name="file-pdf" />
          {company("downloadPdf")}
        </button>
      )}
      {messages && download.busy && (
        <p role="status" className="text-sm text-muted-foreground" data-download-message="">
          {t("preparing")}
        </p>
      )}
      {messages && download.failure && (
        <p role="alert" className="text-sm text-destructive" data-download-message="">
          {t(download.failure)}
        </p>
      )}
    </div>
  );
}
