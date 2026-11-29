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
  subcommodity: "subcommodityIds",
  kpvedCode: "kpvedCodes",
  tnVedCode: "tnVedCodes",
  unit: "unitIds",
  group: "groupIds",
  type: "typeIds",
};
export const literal = (key: Dimension) => key === "source" || key === "kpvedCode" || key === "tnVedCode";
