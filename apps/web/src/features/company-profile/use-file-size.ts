import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";

import type { FileRef } from "./profile-data";

/** Размер файла строкой «N МБ» (`profileAttachments.size`) или «Размер недоступен». */
export function useFileSize() {
  const attachments = useTranslations("profileAttachments");
  const format = useFormat();
  return (file: FileRef) =>
    file.byteSize === null ? attachments("sizeUnknown") : attachments("size", { size: format.number(file.byteSize / (1024 * 1024)) });
}
