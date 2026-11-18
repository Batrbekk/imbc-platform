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
