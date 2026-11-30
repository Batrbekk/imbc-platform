import type { ProfileFile } from "@imbc/contracts";
import { canDownloadFile } from "./file-capabilities";
const MAX_PART = 100 * 1024 * 1024;
const FILE_LIMIT = 25 * 1024 * 1024;
type ArchiveFile = Omit<ProfileFile, "uploadedAt">;
export type Available = ArchiveFile & { versionNumber: number };
/** Keep one archive part within a browser memory budget even when the profile contains many documents. */
export function archiveParts(files: readonly ArchiveFile[]) {
  const parts: Available[][] = [];
  let current: Available[] = [];
  let size = 0;
  for (const file of files.filter(canDownloadFile)) {
    const bytes = file.byteSize ?? FILE_LIMIT;
    if (current.length && (size + bytes > MAX_PART || current.length === 1000)) {
      parts.push(current);
      current = [];
      size = 0;
    }
    current.push(file);
    size += bytes;
  }
  if (current.length) parts.push(current);
  return parts;
}
export async function makeArchive(files: readonly Available[], signal: AbortSignal, current: () => boolean) {
  const { Zip, ZipPassThrough } = await import("fflate");
  const parts: ArrayBuffer[] = [];
  let zipError: Error | null = null;
  const zip = new Zip((error, data) => {
    if (error) zipError = error;
    else parts.push(Uint8Array.from(data).buffer);
  });
  const active = () => {
    if (signal.aborted || !current()) throw new DOMException("Stopped", "AbortError");
    if (zipError) throw zipError;
  };
  let size = 0;
  try {
    for (const [index, file] of files.entries()) {
      active();
      const response = await fetch(`/api/v1/files/${file.fileId}/content?version=${file.versionNumber}`, {
        signal,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
      });
      active();
      if (
        !response.ok ||
        !response.body ||
        /^(text\/html|application\/(?:problem\+)?json)\b/i.test(response.headers.get("content-type") ?? "")
      )
        throw new Error("File unavailable");
      // A fixed numeric prefix prevents filename collisions, relative paths and reserved device names.
      const name =
        (file.originalName ?? "document")
          .normalize("NFC")
        // eslint-disable-next-line no-control-regex -- strip control characters from archive entry names
          .replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "_")
          .replace(/[ .]+$/g, "")
          .slice(0, 180) || "document";
      const entry = new ZipPassThrough(`${String(index + 1).padStart(3, "0")}_${name}`);
      zip.add(entry);
      const reader = response.body.getReader();
      let read = 0;
      try {
        while (true) {
          const result = await reader.read();
          active();
          if (result.done) break;
          read += result.value.byteLength;
          size += result.value.byteLength;
          if (read > FILE_LIMIT || size > MAX_PART) throw new Error("Part too large");
          entry.push(result.value);
        }
        if (read === 0 || (file.byteSize !== null && file.byteSize !== read)) throw new Error("File size changed");
        entry.push(new Uint8Array(), true);
      } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
      } finally {
        reader.releaseLock();
      }
    }
    zip.end();
    active();
    return new Blob(parts, { type: "application/zip" });
  } finally {
    zip.terminate();
  }
}
