import { catalogDownloadContext, type Role } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { UNSAFE_DataRouterContext, useLocation } from "react-router";
import { useTranslations } from "use-intl";

import { catalogSessionProof, readCatalog } from "@/features/catalog-downloads/session-proof";
import { archiveParts, makeArchive, type Available } from "@/features/profile/document-archive-data";
import { canDownloadFile } from "@/features/profile/file-capabilities";
import { useFormat } from "@/i18n/format";
import { meKey, type Me } from "@/lib/session";
import { Button } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { parseCompanyCard } from "./parse-company-card";
import { documentFile, documentItems, unpublishedCard, type DocumentItem } from "./profile-data";

/** The same ordered, published files as the document cards; an exact version referenced twice is saved once. */
function archiveSelection(items: readonly DocumentItem[]) {
  const files = items.map(documentFile).filter(canDownloadFile);
  return archiveParts([...new Map(files.map((file) => [file.fileId + ":" + file.versionId, file])).values()]);
}

const selectionKey = (parts: Available[][]) =>
  JSON.stringify(
    parts.map((part) =>
      part.map((file) => [file.fileId, file.versionId, file.versionNumber, file.byteSize, file.originalName]),
    ),
  );

export function CompanyDocumentArchive({
  items,
  profileId,
  session,
  unavailableNote,
}: {
  items: DocumentItem[];
  profileId: string;
  session?: Me;
  /** Проекция без групповой загрузки (предпросмотр Производителя): видимое объяснение у недоступной кнопки (B-03). */
  unavailableNote?: ReactNode;
}) {
  const identity = session && catalogDownloadContext(session.user);
  const parts = archiveSelection(items);
  const key = selectionKey(parts);
  const location = useLocation();
  return (
    <ArchiveAction
      key={JSON.stringify([location.key, profileId, identity, key])}
      identity={identity}
      role={session?.user.role}
      profileId={profileId}
      parts={parts}
      expected={key}
      note={identity ? undefined : unavailableNote}
    />
  );
}

function ArchiveAction({
  identity,
  role,
  profileId,
  parts,
  expected,
  note,
}: {
  note?: ReactNode;
  identity?: string;
  role?: Role;
  profileId: string;
  parts: Available[][];
  expected: string;
}) {
  const t = useTranslations("portal.company"),
    docs = useTranslations("profileDocuments"),
    format = useFormat();
  const client = useQueryClient();
  const router = useContext(UNSAFE_DataRouterContext)?.router;
  const location = useLocation();
  const job = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false);
  const noteId = useId();
  useLayoutEffect(
    () => () => {
      job.current?.abort();
      job.current = null;
    },
    [],
  );

  async function start(part: Available[], index: number) {
    const version = client.getQueryState(meKey)?.dataUpdateCount;
    const proof = identity && catalogSessionProof(client, identity, version);
    if (version === undefined || !identity || !proof || !part.length || job.current) return;
    const abort = new AbortController();
    const routeCurrent = () =>
      !router || (router.state.navigation.state === "idle" && router.state.location.key === location.key);
    const current = () => job.current === abort && !abort.signal.aborted && proof.current() === true && routeCurrent();
    job.current = abort;
    setBusy(true);
    setFailed(false);
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.query === proof.query && !proof.current()) abort.abort();
    });
    const unsubscribeRoute = router?.subscribe(() => {
      if (!routeCurrent()) abort.abort();
    });
    const verifyPublished = async () => {
      if (!current()) throw new DOMException("Stopped", "AbortError");
      const raw = await readCatalog<unknown>(
        client,
        { identity, proof: version },
        "/v1/catalog/companies/" + encodeURIComponent(profileId),
        abort.signal,
      );
      const card = parseCompanyCard(raw, role, profileId);
      const published = "published" in card ? (card.published ?? (role==="expert" || role==="director" ? unpublishedCard(card, "ru", false).company : null)) : card;
      if (
        !published ||
        selectionKey(
          archiveSelection(
            documentItems(published, "verifiedSections" in published ? published.verifiedSections : null),
          ),
        ) !== expected
      )
        throw new Error("Publication changed");
    };
    try {
      await verifyPublished();
      const blob = await makeArchive(part, abort.signal, current);
      // Files are fetched individually under live server ACL. A last account-bound read also fences
      // publication changes during the download, even if staff can read versions outside the catalogue.
      await verifyPublished();
      if (!current()) return;
      const url = URL.createObjectURL(blob),
        anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `IMBC-${profileId}-documents${parts.length > 1 ? "-" + (index + 1) : ""}.zip`;
      document.body.append(anchor);
      try {
        anchor.click();
      } finally {
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      if (current()) setFailed(true);
    } finally {
      unsubscribe();
      unsubscribeRoute?.();
      if (job.current === abort) {
        job.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <>
      {(parts.length ? parts : [[]]).map((part, index) => (
        <Button
          key={index}
          small
          icon="download-simple"
          data-fa="profile-documents-archive"
          data-fv={profileId}
          disabled={!part.length || !identity || busy}
          aria-busy={busy}
          aria-describedby={note ? noteId : undefined}
          label={
            busy
              ? docs("archiveBusy")
              : parts.length > 1
                ? docs("archivePart", { part: format.number(index + 1), total: format.number(parts.length) })
                : t("downloadAll")
          }
          onClick={() => void start(part, index)}
        />
      ))}
      {note ? (
        <p id={noteId} className="profile-documents-archive-note" data-archive-note="">
          <Icon name="info" />
          <span>{note}</span>
        </p>
      ) : null}
      {failed && (
        <span role="alert" className="text-xs text-destructive">
          {docs("archiveFailed")}
        </span>
      )}
    </>
  );
}
