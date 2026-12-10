import { ApiError } from "@/lib/api";
import { lpsCompanyWriteSchema, type LpsCompanyRead } from "@imbc/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { useFocusFirstInvalid } from "@/portal/ui/field-a11y";
import { lpsApi } from "./api";
import { useLpsAuthority } from "./authority";
import { FormGrid } from "@/portal/ui/form-grid";
import { LpsField, LpsReferenceList } from "./controls";
import { LpsDialog, LpsError } from "./feedback";

export function LpsCompanyEditor({
  retry,
  initial,
  onClose,
  onSaved,
  onDirtyChange,
  onPendingChange,
}: {
  retry: () => void;
  initial: LpsCompanyRead | null;
  onClose: () => void;
  onSaved: (value: LpsCompanyRead) => void;
  onDirtyChange?: (value: boolean) => void;
  onPendingChange?: (value: boolean) => void;
}) {
  const t = useTranslations("lps"),
    client = useQueryClient(),
    authority = useLpsAuthority();
  const [name, setName] = useState(initial?.name ?? ""),
    [countries, setCountries] = useState(initial?.countries.map((value) => value.id) ?? []),
    [invalid, setInvalid] = useState<ReadonlySet<string>>(new Set());
  const [form, focusInvalid] = useFocusFirstInvalid();
  const formId = useId(),
    common = useTranslations("portal.ui");
  const dirty =
    name !== (initial?.name ?? "") ||
    JSON.stringify(countries) !== JSON.stringify(initial?.countries.map((value) => value.id) ?? []);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  const save = useMutation({
    mutationFn: (input: ReturnType<typeof lpsCompanyWriteSchema.parse>) =>
      authority.write(() => lpsApi.saveCompany(initial?.id ?? null, input)),
    onError: (problem) => {
      if (problem instanceof ApiError && problem.code === "validation" && problem.fieldErrors.length) {
        setInvalid(new Set(problem.fieldErrors.map(issue => issue.path.split(".")[0]!)));
        focusInvalid();
      }
    },
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: ["lps"] });
      onSaved(result);
    },
  });
  const submit = () => {
    const result = lpsCompanyWriteSchema.safeParse({ name, countryIds: countries });
    if (!result.success) {
      setInvalid(new Set(result.error.issues.map(issue => String(issue.path[0] ?? ""))));
      focusInvalid();
      return;
    }
    setInvalid(new Set());
    save.mutate(result.data);
  };
  useEffect(() => {
    onPendingChange?.(save.isPending);
  }, [save.isPending, onPendingChange]);
  return (
    <LpsDialog
      title={t(initial ? "editCompany" : "newCompany")}
      description={t("companyDescription")}
      dirty={authority.visible && dirty}
      pending={authority.visible && save.isPending}
      onClose={onClose}
      footer={
        authority.visible
          ? (cancel) => (
              <>
                <Button type="button" variant="outline" disabled={save.isPending} onClick={cancel}>
                  {common("cancel")}
                </Button>
                <Button type="submit" form={formId} disabled={save.isPending}>
                  {t(save.isPending ? "saving" : "save")}
                </Button>
              </>
            )
          : undefined
      }
    >
      {!authority.visible ? (
        <LpsError error={authority.error} retry={retry} />
      ) : (
        <form
          noValidate
          ref={form}
          id={formId}
          className="min-w-0 space-y-4 [&>*]:min-w-0"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <FormGrid cols={1}>
            <LpsField
              label={t("companyNameRequired")}
              value={name}
              required
              onChange={(next) => {
                setName(next);
                if (invalid.has("name") && next.trim()) setInvalid(prev => new Set([...prev].filter(field => field !== "name")));
              }}
              disabled={save.isPending}
              error={invalid.has("name") ? t(name.trim() ? "fieldErrors.invalid" : "companyNameMissing") : undefined}
            />
            <LpsReferenceList
              kind="country"
              label={t("columns.countries")}
              ids={countries}
              selected={initial?.countries}
              error={invalid.has("countryIds") ? t("fieldErrors.invalid") : undefined}
              onChange={next => { setCountries(next); if (invalid.has("countryIds")) setInvalid(prev => new Set([...prev].filter(field => field !== "countryIds"))); }}
              disabled={save.isPending}
            />
          </FormGrid>
          {[...invalid].some(path => path !== "name" && path !== "countryIds") && <p role="alert">{t("errors.validation")}</p>}
          {save.isError && !(save.error instanceof ApiError && save.error.code === "validation" && save.error.fieldErrors.length) && <LpsError error={save.error} />}
        </form>
      )}
    </LpsDialog>
  );
}
