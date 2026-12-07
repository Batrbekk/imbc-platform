// Справочник `region` для тестов «Обзора» (сверка с прототипом 07.12.2026): названия регионов страница берёт только из
// справочника, как каталог. Названия — прототипа (`locales/operator.js`), на языке запроса (`lang`).
import { type ApiReply, stubApi } from "./api";

const NAMES: Record<string, [ru: string, kk: string, en: string]> = {
  "KZ-ABA": ["Абайская область", "Абай облысы", "Abai Region"],
  "KZ-AKM": ["Акмолинская область", "Ақмола облысы", "Akmola Region"],
  "KZ-AKT": ["Актюбинская область", "Ақтөбе облысы", "Aktobe Region"],
  "KZ-ALM": ["Алматинская область", "Алматы облысы", "Almaty Region"],
  "KZ-ATY": ["Атырауская область", "Атырау облысы", "Atyrau Region"],
  "KZ-ZAP": ["Западно-Казахстанская область", "Батыс Қазақстан облысы", "West Kazakhstan Region"],
  "KZ-ZHA": ["Жамбылская область", "Жамбыл облысы", "Zhambyl Region"],
  "KZ-ZHT": ["Жетысуская область", "Жетісу облысы", "Zhetysu Region"],
  "KZ-KAR": ["Карагандинская область", "Қарағанды облысы", "Karaganda Region"],
  "KZ-KUS": ["Костанайская область", "Қостанай облысы", "Kostanay Region"],
  "KZ-KZY": ["Кызылординская область", "Қызылорда облысы", "Kyzylorda Region"],
  "KZ-MAN": ["Мангистауская область", "Маңғыстау облысы", "Mangystau Region"],
  "KZ-PAV": ["Павлодарская область", "Павлодар облысы", "Pavlodar Region"],
  "KZ-SEV": ["Северо-Казахстанская область", "Солтүстік Қазақстан облысы", "North Kazakhstan Region"],
  "KZ-YUZ": ["Туркестанская область", "Түркістан облысы", "Turkistan Region"],
  "KZ-ULY": ["Улытауская область", "Ұлытау облысы", "Ulytau Region"],
  "KZ-VOS": ["Восточно-Казахстанская область", "Шығыс Қазақстан облысы", "East Kazakhstan Region"],
  "KZ-AST": ["Астана", "Астана", "Astana"],
  "KZ-ALA": ["Алматы", "Алматы", "Almaty"],
  "KZ-SHY": ["Шымкент", "Шымкент", "Shymkent"],
};
const LANGS = ["ru", "kk", "en"] as const;

/** Название региона прототипа на языке `lang`. */
export const regionName = (code: string, lang: (typeof LANGS)[number] = "en") => NAMES[code]?.[LANGS.indexOf(lang)] ?? code;

export const regionChoices: ApiReply = (url) => {
  const lang = LANGS.find((value) => value === url.searchParams.get("lang")) ?? "en";
  const items = Object.keys(NAMES).map((code, index) => ({
    id: `00000000-0000-4000-8000-${String(900 + index).padStart(12, "0")}`,
    code,
    name: regionName(code, lang),
    parentCode: null,
  }));
  return Response.json({ items, total: items.length, page: 1, pageSize: 100 });
};

/** `stubApi` со справочником регионов, если тест не подменил его сам. */
export function stubOverviewApi(handlers: Record<string, ApiReply>) {
  return stubApi({ "GET /api/v1/dictionaries/region/choices": regionChoices, ...handlers });
}
