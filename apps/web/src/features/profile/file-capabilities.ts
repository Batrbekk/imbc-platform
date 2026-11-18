import type { ProfileFile } from "@imbc/contracts";
import { z } from "zod";

const uuid = z.uuid();

/** A completed unbound upload is usable in a draft without implying owner download permission. */
export const hasFileContent = (
  file: ProfileFile | null | undefined,
): file is ProfileFile & { versionId: string; versionNumber: number } =>
  !!file &&
  file.contentAvailable === true &&
  uuid.safeParse(file.fileId).success &&
  uuid.safeParse(file.versionId).success &&
  typeof file.versionNumber === "number" &&
  Number.isInteger(file.versionNumber) &&
  file.versionNumber > 0;

export const canDownloadFile = (
  file: ProfileFile | null | undefined,
): file is ProfileFile & { versionId: string; versionNumber: number } =>
  hasFileContent(file) && file.canDownload === true;
export const fileAvailabilityKey = (file: ProfileFile | null | undefined) =>
  hasFileContent(file) ? "available" : "unavailable";
