import type { ProfileFile } from "@imbc/contracts";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/portal/ui/button";
import { Panel } from "@/portal/ui/panel";
import { RowMenu } from "@/portal/ui/row-menu";
import { MobileCardList, MobileRowCard } from "@/portal/ui/mobile-cards";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { ProfileEntryActivity, ProfileEntryFiles } from "./entry-activity";
import { ProfileUploadActivity, ProfileUnsavedUploads, useReportedIds } from "./upload-activity";
import { useProfileFieldId } from "./form-data";
import { formGridClass } from "@/portal/ui/form-grid-class";
import { useFocusFirstInvalid } from "@/portal/ui/field-a11y";
import type { SectionFieldErrors } from "./section-draft";

type Member<T> = { id: string; row: T; index: number };
/** Действия строки для своей разметки списка (`list`): те же окна просмотра, правки и удаления. */
export type RecordListActions<T> = {
  view: (item: Member<T>) => void;
  edit: (item: Member<T>) => void;
  remove: (item: Member<T>) => void;
  /** Файлы, загруженные в окне записи и ещё не сохранённые с разделом. */
  files: Record<string, ProfileFile>;
  hasErrors: (item: Member<T>) => boolean;
};
type Mode = "view" | "edit" | "add" | "remove" | "blocked";
type Active<T> = Member<T> & { mode: Mode; original: T };
export function RecordEditor<T>({
  title,
  hint,
  empty,
  addLabel,
  addToDraftLabel,
  editLabel,
  editTitle,
  viewable = true,
  removeBlocked,
  members,
  path,
  columns,
  describe,
  cells,
  create,
  commit,
  remove,
  count,
  disabled,
  errors,
  validate,
  fields,
  fileIds,
  savedFileIds,
  subsection = false,
  wide = false,
  icon,
  formClassName,
  list,
  action,
  footer,
  flagged = false,
  cardId,
  columnWidths,
}: {
  title: string;
  hint?: string;
  empty: string;
  addLabel?: string;
  addToDraftLabel?: string;
  /** Пункт меню строки «Редактировать» (`t('edit')`), например «Связать площадку и сертификаты» у строки реестра. */
  editLabel?: string;
  /** Заголовок окна правки (`editTitle.*` прототипа, PP:745); иначе — название строки. */
  editTitle?: string | ((row: T) => string);
  /** В меню строки есть «Просмотреть» (PP:1087: у площадок его нет — только «Редактировать» и «Удалить»). */
  viewable?: boolean;
  /**
   * PP:807 `confirmDelete`: строку удалить нельзя (площадка указана у продукции) — вместо подтверждения окно с
   * причиной и одной кнопкой «Закрыть».
   */
  removeBlocked?: (row: T) => { title: string; detail: string } | null;
  members: Member<T>[];
  path: string;
  columns: string[];
  /** Ширины столбцов в процентах вместе со столбцом «Действия» (`widths` прототипа, PP:345); иначе поровну. */
  columnWidths?: number[];
  describe: (row: T, index: number) => string;
  cells: (row: T, index: number) => ReactNode[];
  create?: () => T;
  commit: (id: string, row: T, isNew: boolean) => void;
  remove?: (id: string) => void;
  count: number;
  disabled: boolean;
  errors: SectionFieldErrors;
  validate: (row: T, index: number) => SectionFieldErrors;
  fields: (
    row: T,
    index: number,
    locked: boolean,
    errors: SectionFieldErrors,
    patch: (data: Partial<T>) => void,
  ) => ReactNode;
  fileIds?: (row: T) => string[];
  savedFileIds?: readonly string[];
  /** Список внутри другой карточки (подзаголовок `mfr-subheader`), а не отдельная карточка. */
  subsection?: boolean;
  /** Широкое окно записи (720 px, `manufacturer-product-form`) для форм в две колонки с длинными полями. */
  wide?: boolean;
  /** Значок окна добавления и правки. */
  icon?: string;
  /** Классы формы окна, по умолчанию сетка в две колонки (`formGridClass(2)`). */
  formClassName?: string;
  /** Своя разметка списка вместо таблицы (строки файлов `.mfr-file` документов и сертификатов, PP:473). */
  list?: (members: Member<T>[], actions: RecordListActions<T>) => ReactNode;
  /** Плашка в шапке карточки рядом с кнопкой добавления (`card(title, body, action)`). */
  action?: ReactNode;
  /** Содержимое карточки под списком (например, флажок «У меня нет этого сертификата»). */
  footer?: ReactNode;
  /** MAN-44: содержимое карточки возвращено SME на доработку — жёлтая рамка `.mfr-flagged`. */
  flagged?: boolean;
  /** Якорь карточки для ссылок «Не заполнено». */
  cardId?: string;
}) {
  const w = useTranslations("manufacturerProfileWorkspace"),
    ui = useTranslations("portal.ui"),
    small = useSmallScreen();
  const fieldId = useProfileFieldId(),
    id = useId(),
    reportEntry = useContext(ProfileEntryActivity),
    reportGlobalUpload = useContext(ProfileUploadActivity),
    reportUnsaved = useContext(ProfileUnsavedUploads);
  const [uploadIds, reportLocalUpload] = useReportedIds(),
    [files, setFiles] = useState<Record<string, ProfileFile>>({});
  const remember = useCallback((file: ProfileFile) => setFiles((old) => ({ ...old, [file.fileId]: file })), []);
  const reportUpload = useCallback(
    (key: string, on: boolean) => {
      reportGlobalUpload(key, on);
      reportLocalUpload(key, on);
    },
    [reportGlobalUpload, reportLocalUpload],
  );
  const [active, setActive] = useState<Active<T> | null>(null),
    [local, setLocal] = useState<SectionFieldErrors>({});
  // SYS-06: при отказе фокус — на первом ошибочном поле окна; введённые значения остаются.
  const [formRef, focusInvalid] = useFocusFirstInvalid<HTMLFormElement>();
  const editing = !!active && !disabled && (active.mode === "edit" || active.mode === "add");
  useLayoutEffect(() => {
    reportEntry(id, editing);
    return () => reportEntry(id, false);
  }, [reportEntry, id, editing]);
  const unbound =
    !disabled &&
    !!fileIds &&
    members.some(({ row }) => fileIds(row).some((key) => files[key] && !savedFileIds?.includes(key)));
  useLayoutEffect(() => {
    reportUnsaved(id, unbound);
    return () => reportUnsaved(id, false);
  }, [reportUnsaved, id, unbound]);
  function show(mode: Mode, item: Member<T>) {
    setLocal({});
    setActive({ ...item, mode, original: item.row, row: { ...item.row } });
  }
  function close() {
    setActive(null);
    setLocal({});
  }
  const blocked = active?.mode === "blocked" ? removeBlocked?.(active.original) : null;
  function askRemove(item: Member<T>) {
    show(removeBlocked?.(item.row) ? "blocked" : "remove", item);
  }
  function apply() {
    if (!active || !editing || uploadIds.size) return;
    const nextErrors = validate(active.row, active.index);
    if (Object.keys(nextErrors).length) {
      setLocal(nextErrors);
      focusInvalid();
      return;
    }
    commit(active.id, active.row, active.mode === "add");
    close();
  }
  function patch(data: Partial<T>) {
    setActive((old) => (old ? { ...old, row: { ...old.row, ...data } } : null));
    setLocal({});
  }
  const showAnchor = (hash: string) => {
    const item = members.find(({ index }) => {
      const key = "#" + fieldId(`${path}.${index}`);
      return hash === key || hash.startsWith(key + "-");
    });
    if (item) show(disabled ? "view" : "edit", item);
  };
  useEffect(() => {
    const click = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const link = event.target.closest('a[href^="#"]');
      const dest = link?.getAttribute("href");
      if (dest) showAnchor(dest);
    };
    document.addEventListener("click", click);
    return () => document.removeEventListener("click", click);
  });
  // PP:1084 `manufacturer-profile-row-menu`: «Просмотреть», «Редактировать», «Удалить» — без перестановки строк.
  const menu = (item: Member<T>) => (
    <RowMenu
      name={describe(item.row, item.index)}
      fa="manufacturer-profile-row-menu"
      fv={item.id}
      items={[
        ...(viewable ? [{ id: "view", icon: "eye", label: w("rowView"), onSelect: () => show("view", item) }] : []),
        ...(!disabled
          ? [
              { id: "edit", icon: "pencil-simple", label: editLabel ?? w("rowEdit"), onSelect: () => show("edit", item) },
              ...(remove
                ? [{ id: "remove", icon: "trash", label: w("rowDelete"), danger: true, onSelect: () => askRemove(item) }]
                : []),
            ]
          : []),
      ]}
    />
  );
  const issues = (index: number) =>
    Object.keys(errors).some((k) => k === `${path}.${index}` || k.startsWith(`${path}.${index}.`));
  const Heading = subsection ? "h4" : "h3";
  const card = (
    <section
      // Подсписок (площадки) — цель ссылки «Не заполнено» на группу (`#profile-sites`).
      id={subsection ? fieldId(path) : cardId}
      className={subsection ? "mfr-record-subsection" : "profile-card mfr-card"}
      aria-labelledby={id + "-title"}
    >
      <header className={subsection ? "mfr-subheader" : "profile-card-header"}>
        <div>
          <Heading id={id + "-title"}>{title}</Heading>
          {hint && <p className={subsection ? "section-subtitle" : "text-sm text-muted-foreground"}>{hint}</p>}
        </div>
        {action}
        {create && addLabel && !disabled && (
          <Button
            small
            icon="plus"
            label={addLabel}
            onClick={() => {
              const row = create();
              show("add", { id: "new", row, index: count });
            }}
          />
        )}
      </header>
      <div className={subsection ? "mfr-record-subsection-body" : "profile-card-body"}>
        {list ? (
          list(members, {
            view: (item) => show("view", item),
            edit: (item) => show(disabled ? "view" : "edit", item),
            remove: askRemove,
            files,
            hasErrors: (item) => issues(item.index),
          })
        ) : !members.length ? (
          <p className="text-sm text-muted-foreground">{empty}</p>
        ) : small ? (
          <MobileCardList label={title}>
            {members.map((item) => (
              <MobileRowCard
                key={item.id}
                title={describe(item.row, item.index)}
                menu={menu(item)}
                open={{ onClick: () => show("view", item), fa: "manufacturer-profile-row", fv: item.id }}
                fields={cells(item.row, item.index).map((value, i) => ({ label: columns[i]!, value }))}
              />
            ))}
          </MobileCardList>
        ) : (
          // `F.table` прототипа (js/ui.js): карточка-рамка, фиксированная раскладка столбцов, строки 13 px.
          <div className="imbc-card overflow-hidden">
          <div className="w-full overflow-x-auto thin-scroll">
            <table className="data-table w-full table-fixed border-collapse text-left" data-record-table="" aria-label={title}>
              <colgroup>
                {tableWidths(columns.length + 1, columnWidths).map((width, i) => (
                  <col key={i} style={{ width: `${width}%` }} />
                ))}
              </colgroup>
              <thead>
                <tr className="border-b border-border bg-slate-50/80 text-[12px] font-medium text-slate-500">
                  {columns.map((label) => (
                    <th key={label} scope="col" className="py-3 px-3.5 font-medium">
                      {label}
                    </th>
                  ))}
                  {/* P2-21: «Действия» в таблицах профиля выровнены вправо. */}
                  <th scope="col" className="py-3 px-3.5 font-medium row-actions-cell text-right">
                    {w("actions")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px] tabular-nums">
                {members.map((item) => (
                  <tr key={item.id} id={active?.id === item.id ? undefined : fieldId(`${path}.${item.index}`)} className="hover:bg-slate-50/90 transition-colors">
                    {cells(item.row, item.index).map((cell, i) => (
                      <td key={i} className={i ? "py-3.5 px-3.5 break-words" : "py-3.5 px-3.5 break-words font-medium text-slate-900"}>{cell}</td>
                    ))}
                    <td className="py-3.5 px-3.5 row-actions-cell text-right">
                      {menu(item)}
                      {issues(item.index) && (
                        <Button small label={w("rowErrors")} onClick={() => show(disabled ? "view" : "edit", item)} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </div>
        )}
        {footer}
      </div>
      {active && (
        <Panel
          open
          title={
            active.mode === "blocked"
              ? (blocked?.title ?? "")
              : active.mode === "remove"
                ? w("deleteTitle")
                : active.mode === "add"
                  ? (addLabel ?? title)
                  : active.mode === "edit" && editTitle
                    ? typeof editTitle === "function"
                      ? editTitle(active.original)
                      : editTitle
                    : describe(active.original, active.index)
          }
          // PP:807: подтверждение удаления и отказ — окно `F.panel(..., { alert })` без своего вида (640 px).
          kind={
            active.mode === "remove" || active.mode === "blocked"
              ? undefined
              : wide
                ? "manufacturer-product-form"
                : "manufacturer-profile-row"
          }
          alert={active.mode === "remove" || active.mode === "blocked"}
          icon={
            active.mode === "blocked"
              ? "warning"
              : active.mode === "remove"
                ? "trash"
                : active.mode === "edit"
                  ? "pencil-simple"
                  : (icon ?? "note-pencil")
          }
          dirty={editing && (uploadIds.size > 0 || JSON.stringify(active.original) !== JSON.stringify(active.row))}
          onClose={close}
          footer={
            <>
              <Button
                label={active.mode === "view" || active.mode === "blocked" ? ui("close") : ui("cancel")}
                data-fa="panel-close"
              />
              {editing && (
                <Button primary type="submit" form={id + "-form"} disabled={uploadIds.size > 0} label={active.mode === "add" && addToDraftLabel ? addToDraftLabel : w("rowApply")} />
              )}
              {active.mode === "remove" && remove && !disabled && (
                <Button
                  danger
                  icon="trash"
                  label={w("rowDelete")}
                  onClick={() => {
                    remove(active.id);
                    close();
                  }}
                />
              )}
            </>
          }
        >
          {active.mode === "blocked" ? (
            <p className="text-sm text-slate-600">{blocked?.detail}</p>
          ) : active.mode === "remove" ? (
            <p className="text-sm text-slate-600">{w("deleteDetail", { name: describe(active.original, active.index) })}</p>
          ) : (
            <ProfileUploadActivity value={reportUpload}>
              <ProfileEntryFiles value={{ files, added: remember }}>
                <form
                  ref={formRef}
                  id={id + "-form"}
                  className={formClassName ?? formGridClass(2)}
                  onSubmit={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    apply();
                  }}
                  noValidate
                >
                  {fields(active.row, active.index, !editing, { ...errors, ...local }, patch)}
                </form>
              </ProfileEntryFiles>
            </ProfileUploadActivity>
          )}
        </Panel>
      )}
    </section>
  );
  return flagged ? (
    <div className="mfr-flagged" data-feedback="">
      {card}
    </div>
  ) : (
    card
  );
}

/** Ширины столбцов `F.table`: заданные (сумма 100) или поровну. */
function tableWidths(count: number, widths?: number[]): number[] {
  if (widths && widths.length === count && Math.abs(widths.reduce((a, b) => a + b, 0) - 100) < 1e-6) return widths;
  const unit = Math.floor(10000 / count);
  return Array.from({ length: count }, (_, i) => (i === count - 1 ? 10000 - unit * i : unit) / 100);
}
