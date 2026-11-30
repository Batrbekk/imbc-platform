export type ForecastScope = { expectedAccountId: string; expectedOrganizationId: string };
export const fh = (s: ForecastScope) => ({
  "x-imbc-forecast-account": s.expectedAccountId,
  "x-imbc-forecast-organization": s.expectedOrganizationId,
});
export const polling = { retry: false, gcTime: 0, refetchInterval: 30000, refetchIntervalInBackground: false } as const;
