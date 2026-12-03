import { entryDisplayName,type LpsOperatorReference,type LpsProjectDetails } from "@imbc/contracts";
import { useLocale, useTranslations } from "use-intl";
export const operatorLpsName=(ref:LpsOperatorReference,locale:string)=>entryDisplayName(ref.names,locale as "en"|"ru"|"kk",ref.code);

/** «Производственная площадка» of the design: the project's cities and regions from the record. */
export function operatorProjectSite(details: LpsProjectDetails, locale: string): string {
  return details.locations
    .map((l) => [l.city, l.region ? operatorLpsName(l.region, locale) : null].filter(Boolean).join(", "))
    .filter(Boolean)
    .join("; ");
}

const ROMAN = ["I", "II", "III", "IV"] as const;
/**
 * Planned launch in the words of the interface language (P2-02, glossary): the stored canonical value of
 * `lpsPlannedLaunchSchema` — «TBD», a year, «Q3 2026» or «Q1 2026 / Q4 2027» — becomes «III кв. 2026»,
 * «2026 ж. III тоқсан» or «Q3 2026»; «TBD» becomes «Срок не определён». Empty is «—»; any other text stays as stored.
 */
export function useLaunchText() {
  const t = useTranslations("lpsProjects.launch"), locale = useLocale();
  // «Q3» in English, Roman numerals of the design («III кв. 2022») in Russian and Kazakh.
  const quarter = (q: string, year: string) => t("quarter", { quarter: locale === "en" ? q : ROMAN[Number(q) - 1] ?? q, year });
  return (value: string | null | undefined): string => {
    if (value === null || value === undefined || value === "") return "—";
    if (value === "TBD") return t("tbd");
    const range = /^Q([1-4]) (\d{4}) \/ Q([1-4]) (\d{4})$/.exec(value);
    if (range) return t("range", { from: quarter(range[1]!, range[2]!), to: quarter(range[3]!, range[4]!) });
    const one = /^Q([1-4]) (\d{4})$/.exec(value);
    return one ? quarter(one[1]!, one[2]!) : value;
  };
}

const STAGE_CODES = ["planning", "in_process", "localized", "on_hold"] as const;
/**
 * Stage label of the glossary (P2-02, pattern-registry «Стадия проекта»): the four codes of the release dictionary are
 * named by the interface («Остановленные» / «Stopped», not the stored «Приостановлено» / «On hold»); any other code keeps
 * its dictionary name.
 */
export function useStageName() {
  const t = useTranslations("lpsProjects"), locale = useLocale();
  return (ref: LpsOperatorReference): string => {
    const code = STAGE_CODES.find((value) => value === ref.code);
    return code ? t(`stages.${code}`) : operatorLpsName(ref, locale);
  };
}
