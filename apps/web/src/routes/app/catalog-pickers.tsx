import { type DictionaryChoicesPage } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useFormat } from "@/i18n/format";
import { readCatalog, type CatalogAuthority } from "@/features/catalog-downloads/session-proof";

type Choice = { value: string; label: string };
type PickerProps = { label: string; value: readonly string[]; onChange: (value: string[]) => void };

function Picker({
  label,
  options,
  value,
  onChange,
  empty,
  search,
}: PickerProps & { options: Choice[]; empty?: string; search?: { value: string; set: (value: string) => void } }) {
  // Selected codes from a copied URL remain removable even when a dictionary entry is retired
  // or outside the current search page.
  const choices = [
    ...options,
    ...value
      .filter((code) => !options.some((option) => option.value === code))
      .map((code) => ({ value: code, label: code })),
  ];
  const toggle = (code: string) =>
    onChange(value.includes(code) ? value.filter((item) => item !== code) : [...value, code]);
  return (
    <Command shouldFilter={!search}>
      <CommandInput placeholder={label} {...(search ? { value: search.value, onValueChange: search.set } : {})} />
      <CommandList>
        <CommandEmpty>{empty ?? "—"}</CommandEmpty>
        <CommandGroup>
          {choices.map((option) => (
            <CommandItem
              key={option.value}
              value={option.value}
              keywords={[option.label]}
              onSelect={() => toggle(option.value)}
            >
              <CheckIcon className={cn(value.includes(option.value) ? "opacity-100" : "opacity-0")} />
              {option.label}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

/** Multiple choices inside one filter use OR (OPR-04). */
export function MultiPick(props: PickerProps & { options: Choice[] }) {
  return (
    <Popover>
      <PickerTrigger label={props.label} count={props.value.length} />
      <PopoverContent className="w-64 p-0" align="start">
        <Picker {...props} />
      </PopoverContent>
    </Popover>
  );
}

function PickerTrigger({ label, count }: { label: string; count: number }) {
  const format = useFormat();
  return (
    <PopoverTrigger render={<Button variant="outline" className="justify-between" />}>
      {label}
      {count > 0 && <Badge variant="secondary">{format.number(count)}</Badge>}
      <ChevronsUpDownIcon className="opacity-50" />
    </PopoverTrigger>
  );
}

/** Search dictionary choices in their current language while preserving exact codes in the URL. */
export function CatalogDictionaryPick(props: PickerProps & { authority: CatalogAuthority; kind: "commodity_type" | "certificate_type" | "oked" }) {
  const t = useTranslations("catalog.filters");
  const locale = useLocale();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const id = window.setTimeout(() => setTerm(search.trim()), 250);
    return () => window.clearTimeout(id);
  }, [search]);
  const choices = useQuery({
    queryKey: ["catalog", props.authority.identity, props.authority.proof, "dictionary", props.kind, locale, term],
    enabled: open,
    gcTime: 0,
    queryFn: ({ signal }) =>
      readCatalog<DictionaryChoicesPage>(
        client,
        props.authority,
        "/v1/dictionaries/" +
          props.kind +
          "/choices?" +
          new URLSearchParams({ lang: locale, q: term, pageSize: "100" }),
        signal,
      ),
  });
  const items = choices.isError ? undefined : choices.data;
  const empty = choices.isError ? t("choicesError") : choices.isFetching ? t("choicesLoading") : t("choicesEmpty");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PickerTrigger label={props.label} count={props.value.length} />
      <PopoverContent className="w-72 p-0" align="start">
        <Picker
          {...props}
          options={(items?.items ?? []).map((choice) => ({
            value: choice.code,
            label: choice.name,
          }))}
          empty={empty}
          search={{ value: search, set: setSearch }}
        />
        {items && items.total > items.items.length && (
          <p className="border-t p-2 text-xs text-muted-foreground">{t("choicesMore")}</p>
        )}
      </PopoverContent>
    </Popover>
  );
}
