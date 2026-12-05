import { useRef, type ReactNode } from "react";
import { useTranslations } from "use-intl";

import { buttonClass } from "./button";
import { Icon } from "./icon";

/**
 * Общий выбор файла (SYS-04, B-23): одна локализованная кнопка «Прикрепить файл» / «Выбрать файл» открывает
 * системный диалог; нативное поле скрыто визуально (без «Файл не выбран» рядом с выбранным файлом), но остаётся
 * в документе: подпись `<label for>` и программный выбор работают. После выбора значение поля сбрасывается —
 * повторный выбор того же файла снова вызывает `onFiles`.
 */
export function FilePicker({
  id,
  label,
  accept,
  multiple = false,
  disabled = false,
  busy = false,
  onFiles,
  describedBy,
  invalid,
  icon = "paperclip",
  inputLabel,
}: {
  id: string;
  /** Подпись кнопки; по умолчанию «Прикрепить файл». */
  label?: string;
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  /** Идёт загрузка: кнопка недоступна и называет состояние. */
  busy?: boolean;
  onFiles: (files: File[]) => void;
  describedBy?: string;
  invalid?: boolean;
  icon?: string;
  /** Имя скрытого поля, если у него нет своей `<label for>`. */
  inputLabel?: string;
}) {
  const t = useTranslations("portal.viewer");
  const input = useRef<HTMLInputElement>(null);
  const text = busy ? t("uploading") : (label ?? t("attach"));
  return (
    <span className="file-picker">
      <input
        id={id}
        ref={input}
        type="file"
        className="sr-only"
        tabIndex={-1}
        accept={accept}
        multiple={multiple}
        disabled={disabled || busy}
        aria-label={inputLabel}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length) onFiles(files);
        }}
      />
      <button
        type="button"
        className={buttonClass({ small: true }) + " file-picker-trigger"}
        disabled={disabled || busy}
        aria-describedby={describedBy}
        data-file-picker=""
        onClick={() => input.current?.click()}
      >
        <Icon name={busy ? "circle-notch" : icon} className={busy ? "animate-spin" : undefined} />
        <span>{text}</span>
      </button>
    </span>
  );
}

/** Строка выбранного или загруженного файла: имя один раз, размер, состояние и действие. */
export function PickedFile({
  name,
  meta,
  state = "ready",
  action,
}: {
  name: string;
  meta?: ReactNode;
  state?: "uploading" | "ready" | "error";
  action?: ReactNode;
}) {
  return (
    <div className="picked-file" data-file-state={state}>
      <Icon name={state === "error" ? "warning-circle" : state === "uploading" ? "circle-notch" : "file"} />
      <span className="picked-file-name">
        <span className="picked-file-title" title={name} translate="no">
          {name}
        </span>
        {meta ? <small>{meta}</small> : null}
      </span>
      {action}
    </div>
  );
}
