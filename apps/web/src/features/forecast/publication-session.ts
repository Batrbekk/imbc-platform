import { createContext, useContext } from "react";

export type ForecastScope = { expectedAccountId: string; expectedOrganizationId: string };
export const fh = (s: ForecastScope) => ({
  "x-imbc-forecast-account": s.expectedAccountId,
  "x-imbc-forecast-organization": s.expectedOrganizationId,
});
export const polling = { retry: false, gcTime: 0, refetchInterval: 30000, refetchIntervalInBackground: false } as const;

/**
 * P1-10 (решение владельца 05.12.2026): the same import wizard, edition desk and history serve two writers.
 * The SME publishes over `/v1/imbc/forecast/*` (forecast.publish), the IMBC administrator imports and publishes over
 * `/v1/admin/forecast/*` (forecast.manage); the server checks each route.
 */
export type ForecastRoutes = {
  role: "expert" | "administrator";
  api: "/v1/imbc/forecast" | "/v1/admin/forecast";
  pages: "/imbc/forecast/publication" | "/admin/content/forecast";
};
export const expertForecastRoutes: ForecastRoutes = { role: "expert", api: "/v1/imbc/forecast", pages: "/imbc/forecast/publication" };
export const adminForecastRoutes: ForecastRoutes = { role: "administrator", api: "/v1/admin/forecast", pages: "/admin/content/forecast" };
export const ForecastRoutesContext = createContext<ForecastRoutes>(expertForecastRoutes);
export const useForecastRoutes = () => useContext(ForecastRoutesContext);
