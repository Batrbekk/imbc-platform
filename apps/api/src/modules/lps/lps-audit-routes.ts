/** Audit records use registered route templates, never an individual request's path or query. */
export const LPS_AUDIT_ROUTES = {
  manufacturerProfiles: '/api/v1/lps/manufacturer-profiles',
  companies: '/api/v1/lps/companies',
  company: '/api/v1/lps/companies/:id',
  entries: '/api/v1/lps/entries',
  entry: '/api/v1/lps/entries/:id',
  sourceEvidence: '/api/v1/lps/entries/:id/source-evidence',
  sourceResolutions: '/api/v1/lps/entries/:id/source-evidence/:rowId/resolutions',
  dashboard: '/api/v1/lps/dashboard',
  operatorEntries: '/api/v1/lps/operator/entries',
  operatorEntry: '/api/v1/lps/operator/entries/:id',
  operatorDashboard: '/api/v1/lps/operator/dashboard',
  operatorProjects: '/api/v1/lps/operator/projects',
  operatorProject: '/api/v1/lps/operator/projects/:id',
  operatorProjectOverview: '/api/v1/lps/operator/projects/overview',
  // Retired by P0-01 (owner decision 05.12.2026): the operator no longer reads the source workbook rows. The template
  // stays so the journal keeps showing the reads recorded under it between 30.11 and 05.12.2026.
  operatorProjectEvidence: '/api/v1/lps/operator/projects/:id/source-evidence',
  observerProjects:'/api/v1/lps/observer/projects',
  observerProject:'/api/v1/lps/observer/projects/:id',
  observerProjectOverview:'/api/v1/lps/observer/projects/overview',
  directorProjects:'/api/v1/lps/director/projects',
  directorProject:'/api/v1/lps/director/projects/:id',
  directorProjectOverview:'/api/v1/lps/director/projects/overview',
  administratorProjects:'/api/v1/lps/administrator/projects',
  administratorProject:'/api/v1/lps/administrator/projects/:id',
  administratorProjectOverview:'/api/v1/lps/administrator/projects/overview',
  expertProjects:'/api/v1/lps/expert/projects',
  expertProject:'/api/v1/lps/expert/projects/:id',
  expertProjectOverview:'/api/v1/lps/expert/projects/overview',
  audit: '/api/v1/lps/audit',
} as const;

export type LpsAuditRoute = (typeof LPS_AUDIT_ROUTES)[keyof typeof LPS_AUDIT_ROUTES];
export type LpsAuditAction = 'lps.read' | 'lps.edit' | 'lps.dashboard';

const route = LPS_AUDIT_ROUTES;
// Freeze the pairs actually emitted before the prefix fix. Adding a new route must not add legacy aliases.
const legacyRead = [
  route.companies,
  route.company,
  route.entries,
  route.entry,
  route.sourceEvidence,
  route.sourceResolutions,
  route.operatorEntries,
  route.operatorEntry,
] as const;
const legacyEdit = [route.companies, route.company, route.entries, route.entry, route.sourceResolutions] as const;
const legacyDashboard = [route.dashboard, route.operatorDashboard] as const;
export const LPS_AUDIT_ROUTES_BY_ACTION = {
  'lps.read': { current: [...legacyRead, route.manufacturerProfiles, route.audit, route.operatorProjects, route.operatorProject,route.operatorProjectEvidence,route.directorProjects,route.directorProject,route.administratorProjects,route.administratorProject,route.expertProjects,route.expertProject], legacy: legacyRead },
  'lps.read_open_projects': {current:[route.observerProjects,route.observerProject,route.observerProjectOverview], legacy:[]},
  'lps.edit': { current: legacyEdit, legacy: legacyEdit },
  'lps.dashboard': { current: [...legacyDashboard, route.operatorProjectOverview,route.directorProjectOverview,route.administratorProjectOverview,route.expertProjectOverview], legacy: legacyDashboard },
} as const satisfies Record<LpsAuditAction|'lps.read_open_projects', { current: readonly LpsAuditRoute[]; legacy: readonly LpsAuditRoute[] }>;
