import { useFileSizeLabel } from "@/lib/file-size";

import type { FileRef } from "./profile-data";

/** Размер файла общим форматом (`useFileSizeLabel`: Б, КБ до 1 МБ, МБ) или «Размер недоступен». */
export function useFileSize() {
  const size = useFileSizeLabel();
  return (file: FileRef) => size(file.byteSize);
}
