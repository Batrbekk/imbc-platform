// Geometries use prototype keys; catalogue filters use the real dictionary codes.
export const REGIONS: Record<string, readonly string[]> = {
  abai: ["KZ-ABA", "KZ-10"],
  akmola: ["KZ-AKM", "KZ-11"],
  aktobe: ["KZ-AKT", "KZ-15"],
  "almaty-reg": ["KZ-ALM", "KZ-19"],
  atyrau: ["KZ-ATY", "KZ-23"],
  wko: ["KZ-ZAP", "KZ-27"],
  zhambyl: ["KZ-ZHA", "KZ-31"],
  // KZ-ZHT is the stand dictionary code (import reference data of 30.11.2026, MIG-09/10).
  zhetysu: ["KZ-ZHT", "KZ-ZHE", "KZ-33"],
  karaganda: ["KZ-KAR", "KZ-35"],
  kostanay: ["KZ-KUS", "KZ-KOS", "KZ-39"],
  kyzylorda: ["KZ-KZY", "KZ-43"],
  mangystau: ["KZ-MAN", "KZ-47"],
  pavlodar: ["KZ-PAV", "KZ-55"],
  nko: ["KZ-SEV", "KZ-59"],
  turkestan: ["KZ-YUZ", "KZ-TUR", "KZ-61"],
  ulytau: ["KZ-ULY", "KZ-62"],
  eko: ["KZ-VOS", "KZ-63"],
  "astana-city": ["KZ-AST", "KZ-71"],
  "almaty-city": ["KZ-ALA", "KZ-75"],
  "shymkent-city": ["KZ-SHY", "KZ-SHM", "KZ-79"],
};
