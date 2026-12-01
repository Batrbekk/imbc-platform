export const dimensions = [
  "source",
  "commodity",
  "subcommodity",
  "kpvedCode",
  "tnVedCode",
  "unit",
  "group",
  "type",
] as const;
export type Dimension = (typeof dimensions)[number];
export type ForecastChoice = { id: string; name: string };
export type Choices = Partial<Record<Dimension, ForecastChoice[]>>;
export const wireField: Record<Dimension, string> = {
  source: "sourceGroups",
  commodity: "commodityIds",
  // Решение IMBC 01.12.2026: подкатегория книги — текст строки, поэтому фильтр — по тексту.
  subcommodity: "subcommodityNames",
  kpvedCode: "kpvedCodes",
  tnVedCode: "tnVedCodes",
  unit: "unitIds",
  group: "groupIds",
  type: "typeIds",
};
export const literal = (key: Dimension) =>
  key === "source" || key === "kpvedCode" || key === "tnVedCode" || key === "subcommodity";
