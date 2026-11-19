export interface SeedPlan {
  cohort: string;
  buildSha: string;
  configSha256: string;
  profiles: Array<{ legalName: string; syntheticBin: string }>;
  accounts: Array<{ role: 'operator'; email: string } | { role: 'manufacturer'; email: string; ownsSyntheticBin: string }>;
}

export function createSeedPlan(cohort: string, buildSha: string, configSha256: string): SeedPlan;
export function validateSeedPlan(value: unknown): SeedPlan;
export function readSeedPlan(path: string | undefined): { plan: SeedPlan; sha256: string };
export function pilotCount(value?: string): number;
export function verifyCatalogCohort(
  expected: ReadonlyMap<string, SeedPlan['profiles'][number]>,
  search: (page: number, pageSize: number) => Promise<{
    contractVersion: number;
    view: string;
    total: number;
    page: number;
    pageSize: number;
    items: readonly { profileId: string; nameRu: string; bin: string }[];
  }>,
  verifyCompany: (profileId: string) => Promise<boolean>,
): Promise<number>;

export function matchesSeededCompany(card: unknown, id: string, profile: SeedPlan['profiles'][number] | undefined, links?: { siteId: string; lineId: string }): boolean;
