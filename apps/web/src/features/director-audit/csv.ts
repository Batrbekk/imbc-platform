import { useTranslations } from "use-intl";
import { useAuditLabels } from "./labels";

/**
 * CSV журнала аудита на языке интерфейса (LANG-01, LANG-02). Сервер отдаёт выборку с кодами столбцов и событий
 * (`event_id`, `account.blocked`, `success`…) и сам пишет выгрузку в журнал (`audit.export`); подписи хранятся только
 * в файлах сообщений веба, поэтому строка заголовков и столбцы с кодами переводятся здесь, перед сохранением файла.
 * Идентификаторы, имена и названия объектов (данные пользователей, LANG-05) не меняются.
 */
export type AuditCsvLabels = {
  header: (column: string) => string;
  cell: (column: string, value: string) => string;
};

/** RFC 4180: поля в кавычках (`""` внутри), разделитель — запятая, строки — CRLF или LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false,
    i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 2;
        continue;
      }
      if (c === '"') quoted = false;
      else field += c;
      i++;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\r" || c === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (c === "\r" && text[i + 1] === "\n") i++;
    } else field += c;
    i++;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Как `cell` сервера: значение, начинающееся с формулы, получает апостроф (защита от CSV-инъекции). */
function quote(value: string): string {
  const safe = /^[\s\uFEFF]*[=+@-]/u.test(value) || /^[\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

/** Переводит заголовки и коды выгрузки сервера; BOM и CRLF сохраняются, чтобы Excel открыл файл в UTF-8. */
export function localizeAuditCsv(text: string, labels: AuditCsvLabels): string {
  const [header, ...rows] = parseCsv(text.replace(/^\uFEFF/u, ""));
  if (!header) return text;
  // Столбец с данными пользователя может совпасть с кодом: переводятся только известные столбцы с кодами.
  const lines = [
    header.map((column) => quote(labels.header(column))).join(","),
    ...rows.map((row) => row.map((value, index) => quote(labels.cell(header[index] ?? "", value))).join(",")),
  ];
  return "\uFEFF" + lines.map((line) => line + "\r\n").join("");
}

/** Подписи CSV директора; страница администратора передаёт свои подписи действий и ролей. */
export function useAuditCsvLabels(overrides: Partial<{ action: (code: string) => string; role: (role: string | null) => string }> = {}): AuditCsvLabels {
  const t = useTranslations("directorAudit"),
    admin = useTranslations("adminAudit"),
    labels = useAuditLabels();
  const action = overrides.action ?? labels.action,
    role = overrides.role ?? labels.role;
  const codes: Record<string, (value: string) => string> = {
    action,
    category: (value) => (t.has("category." + value) ? t("category." + value) : value),
    result: (value) => (t.has("result." + value) ? t("result." + value) : value),
    actor_role: (value) => (value ? role(value) : ""),
    identity_source: (value) => (t.has("csv.source." + value) ? t("csv.source." + value) : value),
    object_type: (value) => (value ? labels.object(value) : ""),
    event_kind: (value) => (admin.has("kinds." + value) ? admin("kinds." + value) : value),
  };
  return {
    header: (column) => (/^[a-z_]+$/.test(column) && t.has("csv.column." + column) ? t("csv.column." + column) : column),
    cell: (column, value) => (codes[column] ? codes[column](value) : value),
  };
}
