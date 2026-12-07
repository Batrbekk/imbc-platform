import { useTranslations } from "use-intl";

/** MAN-23: only manual annual capacities use these labels; forecast and registry units stay as supplied. */
export function useAnnualCapacityLabel() {
  const t = useTranslations("profileProducts");
  const labels: Record<string, string> = {
    pieces: t("annualPieces"), tonnes: t("annualTonnes"), metres: t("annualMetres"),
    sets: t("annualSets"), L: t("annualLitres"),
  };
  return (code: string, fallback: string) => labels[code] ?? fallback;
}
