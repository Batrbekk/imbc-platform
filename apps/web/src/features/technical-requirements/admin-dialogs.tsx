import { MAX_FILE_BYTES, type DictionaryChoice, type TechnicalRequirementsKind } from "@imbc/contracts";
import { useId, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";

import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFormat } from "@/i18n/format";
import { FilePicker, PickedFile } from "@/portal/ui/file-picker";

import { activeDocument, requirementsAdminIssue, type Maintenance, type Product } from "./admin-data";

export type Editor =
  | { type: "create" }
  | { type: "rename"; product: Product }
  | { type: "retire"; product: Product }
  | { type: "upload"; product: Product; kind: TechnicalRequirementsKind }
  | { type: "remove"; product: Product; kind: TechnicalRequirementsKind };

type Props = {
  editor: Editor;
  groups: readonly DictionaryChoice[];
  pending: boolean;
  error: unknown;
  close(): void;
  refresh(): void;
  submit(change: Maintenance): void;
};

function EditorError({ error, refresh }: Pick<Props, "error" | "refresh">) {
  const t = useTranslations("technicalRequirementsAdmin");
  if (!error) return null;
  const issue = requirementsAdminIssue(error);
  return (
    <Alert variant="destructive">
      <AlertDescription>
        <p>{t(issue)}</p>
        {(issue === "superseded" || issue === "notAllowed" || issue === "missing") && (
          <Button type="button" variant="link" className="h-auto p-0" onClick={refresh}>
            {t("refresh")}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

export function MaintenanceDialog(props: Props) {
  const { editor, pending, error, close, submit, groups } = props;
  const t = useTranslations("technicalRequirementsAdmin");
  const viewer = useTranslations("portal.viewer");
  const format = useFormat();
  const labelId = useId();
  const groupId = useId();
  const fileId = useId();
  const consentId = useId();
  const [label, setLabel] = useState(editor.type === "rename" ? editor.product.productLabel : "");
  const [commodityGroupId, setGroup] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [prepared, setPrepared] = useState(false);
  const gone = ["superseded", "notAllowed", "missing"].includes(requirementsAdminIssue(error)) && !!error;
  const locked = pending || gone;

  if (editor.type === "retire" || editor.type === "remove") {
    const retire = editor.type === "retire";
    return (
      <AlertDialog
        open
        onOpenChange={(open) => {
          if (!open && !pending) close();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {retire ? t("retireTitle") : t("removeTitle", { kind: t(editor.kind) })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {retire
                ? t("retireConfirm", { product: editor.product.productLabel })
                : t("removeConfirm", { product: editor.product.productLabel, kind: t(editor.kind) })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <EditorError error={error} refresh={props.refresh} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{t("cancel")}</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={locked}
              onClick={() =>
                submit(
                  editor.type === "retire"
                    ? { type: "retire", product: editor.product }
                    : { type: "remove", product: editor.product, kind: editor.kind },
                )
              }
            >
              {pending ? t("saving") : t(retire ? "retire" : "remove")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  const labelValid = label.trim().length > 0 && label.trim().length <= 240 && !/\p{Cc}/u.test(label);
  const fileValid = file !== null && file.size > 0 && file.size <= MAX_FILE_BYTES && /\.pdf$/iu.test(file.name);
  const selected = groups.some((group) => group.id === commodityGroupId);
  const valid =
    editor.type === "upload"
      ? fileValid && prepared
      : labelValid && (editor.type === "create" ? selected : label.trim() !== editor.product.productLabel);
  const uploadKind = editor.type === "upload" ? t(editor.kind) : null;
  const title =
    editor.type === "create"
      ? t("create")
      : editor.type === "rename"
        ? t("rename")
        : activeDocument(editor.product, editor.kind)
          ? t("replaceTitle", { kind: uploadKind! })
          : t("uploadTitle", { kind: uploadKind! });

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || locked) return;
    if (editor.type === "create" && commodityGroupId) submit({ type: "create", commodityGroupId, label });
    if (editor.type === "rename") submit({ type: "rename", product: editor.product, label });
    if (editor.type === "upload" && file) submit({ type: "upload", product: editor.product, kind: editor.kind, file });
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {editor.type === "upload"
              ? t("uploadDescription", {
                  product: editor.product.productLabel,
                  size: format.number(MAX_FILE_BYTES / 1024 ** 2),
                })
              : t(editor.type === "create" ? "createDescription" : "renameDescription")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          {editor.type === "create" && (
            <div className="space-y-2">
              <Label htmlFor={groupId}>{t("group")}</Label>
              <Select
                value={commodityGroupId}
                items={groups.map((group) => ({ value: group.id, label: group.name }))}
                onValueChange={setGroup}
                disabled={locked}
              >
                <SelectTrigger id={groupId} className="w-full">
                  <SelectValue placeholder={t("pickGroup")} />
                </SelectTrigger>
                <SelectContent>
                  {groups.map((group) => (
                    <SelectItem value={group.id} key={group.id}>
                      {group.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {editor.type === "upload" ? (
            <>
              <div className="space-y-2">
                <Label htmlFor={fileId}>{t("pdf")}</Label>
                {/* B-23: общий выбор файла — своя кнопка и отдельная строка выбранного PDF, без нативного «Файл не выбран». */}
                <div className="file-picker-field">
                  <FilePicker
                    id={fileId}
                    label={viewer(file ? "replace" : "choose")}
                    accept=".pdf,application/pdf"
                    disabled={locked}
                    invalid={!!file && !fileValid}
                    describedBy={fileId + "-state"}
                    onFiles={([picked]) => {
                      setFile(picked ?? null);
                      setPrepared(false);
                    }}
                  />
                  <div id={fileId + "-state"}>
                    {file ? (
                      <PickedFile
                        name={file.name}
                        state={fileValid ? "ready" : "error"}
                        meta={viewer("sizeMb", { size: format.number(Math.max(0.1, Math.round((file.size / 1024 ** 2) * 10) / 10)) })}
                      />
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        {viewer("pdfHint", { size: format.number(MAX_FILE_BYTES / 1024 ** 2) })}
                      </p>
                    )}
                  </div>
                </div>
                {file && !fileValid && (
                  <p role="alert" className="text-sm text-destructive">
                    {t("badPdf")}
                  </p>
                )}
              </div>
              <div className="flex items-start gap-2">
                <Checkbox
                  id={consentId}
                  checked={prepared}
                  disabled={locked || !fileValid}
                  onCheckedChange={setPrepared}
                />
                <Label htmlFor={consentId} className="leading-relaxed">
                  {t("prepared")}
                </Label>
              </div>
            </>
          ) : (
            <div className="space-y-2">
              <Label htmlFor={labelId}>{t("productLabel")}</Label>
              <Input
                id={labelId}
                value={label}
                maxLength={240}
                disabled={locked}
                onChange={(event) => setLabel(event.currentTarget.value)}
                required
              />
            </div>
          )}
          <EditorError error={error} refresh={props.refresh} />
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={pending} />}>
              {t("cancel")}
            </DialogClose>
            <Button type="submit" disabled={locked || !valid}>
              {pending ? t("saving") : t(editor.type === "upload" ? "publish" : "save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
