import { FieldErrorText } from "@/portal/ui/field";
import { fieldInvalidProps } from "@/portal/ui/field-a11y";
import { lpsManufacturerLookupResponseSchema } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { api } from "@/lib/api";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useLpsAuthority, mayLinkProfile } from "./authority";
import { LpsError } from "./feedback";
import { useLegalFormLabels } from "@/features/catalogue/legal-form-label";

function useProfiles(key: "profileId" | "q", value: string) {
  const authority = useLpsAuthority(),
    locale = useLocale();
  return useQuery({
    queryKey: [...authority.key, "manufacturer-profiles", locale, key, value],
    enabled: mayLinkProfile(authority) && (key === "profileId" ? !!value : value.length >= 2),
    gcTime: 0,
    staleTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      authority.read(
        signal,
        async () =>
          lpsManufacturerLookupResponseSchema.parse(
            await api("/v1/lps/manufacturer-profiles?" + new URLSearchParams({ [key]: value, locale }), { signal }),
          ).items,
      ),
  });
}
export function LinkedProfile({ value }: { value: string }) {
  const t = useTranslations("lpsProjects.profileLookup"),
    r = useProfiles("profileId", value),
    // Delta v1.4: «КазСтрой · ТОО · БИН».
    formLabel = useLegalFormLabels();
  if (r.isError) return <LpsError error={r.error} retry={() => void r.refetch()} />;
  const item = r.data?.find((x) => x.id === value);
  return (
    <span>
      {item ? [item.name, formLabel(item.legalForm), item.bin].filter(Boolean).join(" · ") : r.isPending ? t("loading") : t("unavailable")}
    </span>
  );
}
export function ManufacturerProfilePicker({
  error,
  value,
  onChange,
  disabled,
}: {
  value: string;
  error?: string;
  onChange: (id: string) => void;
  disabled: boolean;
}) {
  const t = useTranslations("lpsProjects.profileLookup"),
    id = useId(),
    formLabel = useLegalFormLabels();
  const [input, setInput] = useState(""),
    [term, setTerm] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setTerm(input.trim()), 220);
    return () => clearTimeout(timer);
  }, [input]);
  const r = useProfiles("q", term),
    current = input.trim() === term && term.length >= 2;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {t("label")}
      </label>
      {value && (
        <div className="flex items-center gap-2">
          <LinkedProfile value={value} />
          <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => onChange("")}>
            {t("unlink")}
          </Button>
        </div>
      )}
      <Input
        {...fieldInvalidProps(id, error)}
        type="search"
        id={id}
        aria-label={t("search")}
        placeholder={t("search")}
        maxLength={120}
        disabled={disabled}
        value={input}
        onChange={(ev) => setInput(ev.target.value)}
      />
      <p className="text-xs text-muted-foreground">{t("hint")}</p>
      <FieldErrorText id={id}>{error}</FieldErrorText>
      {current &&
        (r.isError ? (
          <LpsError error={r.error} retry={() => void r.refetch()} />
        ) : r.isPending ? (
          <p role="status">{t("loading")}</p>
        ) : r.data.length ? (
          <ul className="max-h-48 overflow-y-auto rounded-lg border">
            {r.data.map((item) => (
              <li key={item.id}>
                <button
                  className="w-full p-2 text-left hover:bg-muted"
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    onChange(item.id);
                    setInput("");
                    setTerm("");
                  }}
                >
                  {[item.name, formLabel(item.legalForm), item.bin].filter(Boolean).join(" · ")}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status">{t("empty")}</p>
        ))}
    </div>
  );
}
