import {
  lpsCompanyListSchema, lpsCompanyReadSchema, lpsDashboardSchema, lpsEntryReadSchema, lpsEvidencePageSchema, lpsListSchema,
  lpsSourceResolutionPageSchema, lpsSourceResolutionSchema,
  type LpsCompanyWrite, type LpsEntrySubmission, type LpsSourceResolutionWrite,
} from "@imbc/contracts";
import { api, ApiError } from "@/lib/api";

const evidenceEndpoint = (entryId: string) => `/v1/lps/entries/${encodeURIComponent(entryId)}/source-evidence`;
const resolutionsEndpoint = (entryId: string, rowId: string) => `${evidenceEndpoint(entryId)}/${encodeURIComponent(rowId)}/resolutions`;
const pageQuery = (offset: number, limit: number) => new URLSearchParams({ offset: String(offset), limit: String(limit) });

export const lpsApi = {
  entry: async (id: string, locale: string, signal?: AbortSignal) => lpsEntryReadSchema.parse(await api(`/v1/lps/entries/${id}?${new URLSearchParams({ locale, includeAttachment:"1" })}`, { signal })),
  evidence: async (entryId: string, offset: number, limit: number, signal: AbortSignal) => {
    const page = lpsEvidencePageSchema.parse(await api(`${evidenceEndpoint(entryId)}?${pageQuery(offset, limit)}`, { signal }));
    if (page.entryId !== entryId || page.offset !== offset || page.limit !== limit) throw new Error("Unexpected source evidence page");
    return page;
  },
  sourceDecisions: async (entryId: string, rowId: string, offset: number, limit: number, signal: AbortSignal) => {
    const page = lpsSourceResolutionPageSchema.parse(await api(`${resolutionsEndpoint(entryId, rowId)}?${pageQuery(offset, limit)}`, { signal }));
    if (page.entryId !== entryId || page.rowId !== rowId || page.offset !== offset || page.limit !== limit) throw new Error("Unexpected source decision history");
    return page;
  },
  addSourceDecision: async (entryId: string, rowId: string, decision: LpsSourceResolutionWrite, signal: AbortSignal) => {
    const recorded = lpsSourceResolutionSchema.parse(await api(resolutionsEndpoint(entryId, rowId), { method: "POST", json: decision, signal }));
    if (recorded.recordedBy !== decision.expectedAccountId) throw new ApiError(403, "lps_evidence_session_changed", "Source decision author changed");
    if (recorded.supersedesId !== decision.supersedesId || recorded.decision !== decision.decision) throw new Error("Unexpected source decision receipt");
    return recorded;
  },
  company: async (id: string, locale: string, signal?: AbortSignal) => lpsCompanyReadSchema.parse(await api(`/v1/lps/companies/${id}?${new URLSearchParams({ locale })}`, { signal })),
  entries: async (query: string, signal?: AbortSignal) => lpsListSchema.parse(await api(`/v1/lps/entries?${query}`, { signal })),
  dashboard: async (query: string, signal?: AbortSignal) => lpsDashboardSchema.parse(await api(`/v1/lps/dashboard?${query}`, { signal })),
  companies: async (query: string, signal?: AbortSignal) => lpsCompanyListSchema.parse(await api(`/v1/lps/companies?${query}`, { signal })),
  saveCompany: async (id: string | null, input: LpsCompanyWrite) => lpsCompanyReadSchema.parse(await api(`/v1/lps/companies${id ? `/${id}` : ""}`, { method: id ? "PUT" : "POST", json: input })),
  saveEntry: async (id: string | null, input: LpsEntrySubmission) => lpsEntryReadSchema.parse(await api(`/v1/lps/entries${id ? `/${id}` : ""}`, { method: id ? "PUT" : "POST", json: input })),
  saveEntryWithAttachment: async (id:string|null, entry:LpsEntrySubmission, file:File, proof:{expectedAccountId:string;expectedOrganizationId:string;expectedVersionId:string|null}) => {
    const data=new FormData();data.set("file",file);data.set("input",JSON.stringify({entry,...proof}));
    return lpsEntryReadSchema.parse(await api(`/v1/lps/entries${id ? "/"+id : ""}/with-attachment`,{method:id?"PUT":"POST",body:data}));
  },
  deleteCompany: (id: string) => api<void>(`/v1/lps/companies/${id}`, { method: "DELETE" }),
  deleteEntry: (id: string) => api<void>(`/v1/lps/entries/${id}`, { method: "DELETE" }),
};
