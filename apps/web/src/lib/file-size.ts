import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";

const KB = 1024,
  MB = 1024 * 1024;

/**
 * Общий формат размера файла (замечание владельца 06.12.2026: у маленького файла было «0 МБ»).
 * Меньше 1 КБ — байты, меньше 1 МБ — целые КБ, дальше — МБ с одним знаком после запятой.
 * Неизвестный размер — «Размер недоступен».
 */
export function useFileSizeLabel() {
  const t = useTranslations("fileSize");
  const format = useFormat();
  return (bytes: number | null | undefined) => {
    if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return t("unknown");
    if (bytes < KB) return t("bytes", { size: format.number(bytes) });
    if (bytes < MB) return t("kb", { size: format.number(Math.max(1, Math.round(bytes / KB))) });
    return t("mb", { size: format.number(Math.round((bytes / MB) * 10) / 10) });
  };
}
