export interface PublicCabinetRoute {
  path: string;
  api: string;
  selector: string;
  kind: 'menu' | 'utility' | 'secondary';
  params?: Record<string, string>;
  also?: string[];
}
export const publicRoles: readonly string[];
export function publicCabinetPlan(role: string, expanded?: boolean): PublicCabinetRoute[];
export function matchesMatrixGet(url: URL, endpoint: string, params?: Record<string, string>): boolean;
