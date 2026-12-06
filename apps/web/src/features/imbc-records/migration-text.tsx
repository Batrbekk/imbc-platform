import { useTranslations } from "use-intl";
import { useFormat } from "@/i18n/format";

/**
 * Замечания владельца 06.12.2026: служебные английские шаблоны перенесённых заметок (импорт 30.11.2026) показываются
 * подписью на языке интерфейса; значение после подписи — как в источнике. Хранимый текст не меняется: исходная строка
 * остаётся в подсказке (`title`). Свободный текст источника показывается как есть с пометкой «Из исходных данных».
 */
const LABELS: [prefix: string, key: string][] = [
  ["Address in source (production purpose not confirmed)", "addressUnconfirmed"],
  ["Region in source (production purpose not confirmed)", "regionUnconfirmed"],
  ["Source values without an approved dictionary entry", "unmappedValues"],
  ["Site visit in source", "siteVisit"],
  ["Supply to Operators", "operatorSupply"],
  ["TN VED codes in source (association to goods not confirmed)", "tnvedUnconfirmed"],
  ["Other company phones in source", "otherPhones"],
  ["Phone text not recognized as a number", "phoneText"],
  ["Other company e-mails in source", "otherEmails"],
  ["Other address values in source (not used)", "otherAddresses"],
  ["Website in source not usable as a link", "websiteText"],
  ["Other English name values in source (not used)", "otherNamesEn"],
  ["Other legal name values in source (not used)", "otherLegalNames"],
  ["Other region values in source (not used)", "otherRegions"],
  ["Other website values in source (not used)", "otherWebsites"],
];
const IIN =
  /^Legal form label: (.+?)\. The identifier in the source is an IIN, not a BIN of a legal entity\. Accepted as a manufacturer \(decision of (\d{4}-\d{2}-\d{2})\)\.$/u;
const MISSING = /^Marked Yes but not found in registry on (\d{2}\.\d{2}\.\d{4}) - verify$/u;
const NAMESAKE = /^Namesake in registry under BIN (\d{12}) \((.+)\) - verify whether same company$/u;

/** Локализованная строка или `null`, если строка не служебный шаблон импорта. */
function useMigrationLine() {
  const t = useTranslations("imbcRecords.migration"),
    yesNo = useTranslations("imbcRecords"),
    f = useFormat();
  return (line: string): string | null => {
    const iin = IIN.exec(line);
    if (iin) return t("iinManufacturer", { label: iin[1]!, date: f.dateNumeric(iin[2]!) });
    const missing = MISSING.exec(line);
    if (missing) return t("registryMissing", { date: missing[1]! });
    const namesake = NAMESAKE.exec(line);
    if (namesake) return t("registryNamesake", { bin: namesake[1]!, name: namesake[2]! });
    for (const [prefix, key] of LABELS) {
      if (!line.startsWith(prefix + ": ")) continue;
      let value = line.slice(prefix.length + 2);
      if (key === "siteVisit")
        value = value
          .replace(/^(Yes|No)\b/u, (word) => yesNo(word === "Yes" ? "yes" : "no"))
          .replace(/\s*\|\s*$/u, "");
      return `${t(key)}: ${value}`;
    }
    return null;
  };
}

/** Текст заметки: шаблоны импорта — подписью на языке интерфейса, иное — как в источнике. */
export function NoteText({ body, migrated, clamp = false }: { body: string; migrated: boolean; clamp?: boolean }) {
  const t = useTranslations("imbcRecords"),
    line = useMigrationLine();
  if (!migrated)
    return <p className={clamp ? "record-note-text record-note-text--clamp" : "record-note-text"}>{body}</p>;
  const lines = body.split("\n").map((raw) => ({ raw, shown: line(raw) }));
  const free = lines.some((x) => x.shown === null && x.raw.trim() !== "");
  return (
    <div className="min-w-0" data-migration-text={free ? "source" : "template"}>
      <p className={clamp ? "record-note-text record-note-text--clamp" : "record-note-text"} title={free ? undefined : body}>
        {lines.map((x, i) => (
          <span key={i} className="block">
            {x.shown ?? x.raw}
          </span>
        ))}
      </p>
      {free ? <small className="record-note-origin">{t("fromSource")}</small> : null}
    </div>
  );
}
