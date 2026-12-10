import {
  entryDisplayName,
  type DictionaryCode,
  type DictionaryChoicesPage,
  type LpsReferenceBase,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useFormat } from "@/i18n/format";
import { api } from "@/lib/api";
import { Button } from "@/portal/ui/button";
import { DatePicker } from "@/portal/ui/date-picker";
import { Field } from "@/portal/ui/field";
import { fieldErrorId } from "@/portal/ui/field-a11y";
import { SearchCombobox } from "@/portal/ui/search-combobox";
import { useLpsAuthority } from "./authority";
export function LpsField({
  label,
  value,
  onChange,
  disabled,
  multiline,
  type = "text",
  hint,
  error,
  inputMode,
  required,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  multiline?: boolean;
  type?: string;
  hint?: string;
  error?: string;
  inputMode?: "decimal" | "numeric";
  required?: boolean;
}) {
  const id = useId(),
    props = {
      id,
      value,
      disabled,
      "aria-required": required || undefined,
      "aria-invalid": !!error || undefined,
      "aria-describedby": [hint && id + "-hint", error && id + "-error"].filter(Boolean).join(" ") || undefined,
    };
  return (
    <Field id={id} label={label} error={error}>
      {multiline ? (
        <Textarea {...props} onChange={(e) => onChange(e.target.value)} />
      ) : type === "date" ? (
        <DatePicker {...props} onValueChange={onChange} />
      ) : (
        <Input {...props} type={type} inputMode={inputMode} onChange={(e) => onChange(e.target.value)} />
      )}
      {hint && (
        <p id={id + "-hint"} className="section-subtitle">
          {hint}
        </p>
      )}
    </Field>
  );
}
export type LpsChoice = Pick<LpsReferenceBase, "id" | "code" | "names" | "retiredAt">;

/** The same searchable field as the Due Diligence company lookup. Each pick adds one stable ID;
 * selected chips survive a different server search, paging and retirement of a dictionary entry. */
export function LpsReferenceList({
  kind,
  label,
  ids,
  selected = [],
  onChange,
  disabled,
  includeUnknown,
  error,
}: {
  kind: DictionaryCode;
  label: string;
  ids: readonly string[];
  selected?: readonly LpsChoice[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  includeUnknown?: boolean;
  error?: string;
}) {
  const id = useId(),
    locale = useLocale() as "ru" | "kk" | "en",
    t = useTranslations("lps"),
    format = useFormat(),
    authority = useLpsAuthority();
  const [draft, setDraft] = useState(""),
    [request, setRequest] = useState({ q: "", page: 1 }),
    [added, setAdded] = useState<LpsChoice[]>([]);
  useEffect(() => {
    const q = draft.trim();
    if (q === request.q) return;
    const timer = setTimeout(() => setRequest({ q, page: 1 }), 250);
    return () => clearTimeout(timer);
  }, [draft, request.q]);
  const { q, page } = request,
    params = new URLSearchParams({ q, lang: locale, page: String(page), pageSize: "100", scope: "lps" });
  const result = useQuery({
    queryKey: [...authority.key, "reference", kind, locale, q, page],
    enabled: authority.visible && !disabled,
    gcTime: 0,
    queryFn: ({ signal }) =>
      authority.read(signal, () =>
        api<DictionaryChoicesPage>("/v1/dictionaries/" + kind + "/choices?" + params, { signal }),
      ),
  });
  const loading = draft.trim() !== q || result.isPending;
  const items: LpsChoice[] =
    loading || result.isError
      ? []
      : (result.data?.items ?? []).map((x) => ({
          id: x.id,
          code: x.code,
          names: { en: null, ru: null, kk: null, [locale]: x.name },
          retiredAt: null,
        }));
  const known = new Map([...selected, ...added, ...items].map((item) => [item.id, item]));
  const name = (x: LpsChoice) =>
    x.code +
    " — " +
    entryDisplayName(x.names, locale, x.code) +
    (x.retiredAt ? " (" + t("retired") + ")" : "") +
    (kind === "programme" && x.code === "LC" ? " (" + t("legacy") + ")" : "");
  const pages = Math.max(1, Math.ceil((result.data?.total ?? 0) / 100));
  return (
    <Field id={id} label={label} error={error}>
      {ids.length > 0 && (
        <ul className="mfr-dev-chips" aria-label={label}>
          {ids.map((key) => {
            const caption =
              key === "unknown" ? t("unknown") : known.has(key) ? name(known.get(key)!) : t("selectedReference");
            return (
              <li key={key}>
                <button
                  type="button"
                  className="selected-chip"
                  disabled={disabled}
                  aria-label={t("remove") + ": " + caption}
                  onClick={() => onChange(ids.filter((x) => x !== key))}
                >
                  <span>{caption}</span>
                  <i className="ph ph-x" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <SearchCombobox<LpsChoice>
        id={id}
        label={label}
        items={items}
        invalid={!!error}
        describedBy={error ? fieldErrorId(id) : undefined}
        itemDisabled={(x) => ids.includes(x.id)}
        value={null}
        inputValue={draft}
        disabled={disabled}
        maxLength={100}
        itemKey={(x) => x.id}
        itemLabel={name}
        placeholder={t("referenceSearch", { label })}
        empty={loading ? t("loading") : result.isError ? t("referenceError") : t("referenceEmpty")}
        clearSearchAfterPick
        onInputValueChange={setDraft}
        onValueChange={(x) => {
          if (!x || ids.includes(x.id)) return;
          setAdded((prev) => [...prev.filter((v) => v.id !== x.id), x]);
          onChange([...ids, x.id]);
          setDraft("");
          setRequest({ q: "", page: 1 });
        }}
      />
      {result.isError && (
        <div role="alert">
          {t("referenceError")} <Button small label={t("retry")} onClick={() => void result.refetch()} />
        </div>
      )}
      {pages > 1 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Button
            small
            label={t("previous")}
            disabled={disabled || loading || page === 1}
            onClick={() => setRequest({ q, page: page - 1 })}
          />
          <span>{t("page", { page: format.number(page), pages: format.number(pages) })}</span>
          <Button
            small
            label={t("next")}
            disabled={disabled || loading || page >= pages}
            onClick={() => setRequest({ q, page: page + 1 })}
          />
        </div>
      )}
      {includeUnknown && (
        <Button
          small
          label={t("addUnknown")}
          disabled={disabled || ids.includes("unknown")}
          onClick={() => onChange([...ids, "unknown"])}
        />
      )}
    </Field>
  );
}
