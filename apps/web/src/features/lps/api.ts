import {
  lpsCompanyListSchema, lpsCompanyReadSchema, lpsDashboardSchema, lpsEntryReadSchema, lpsListSchema,
  type LpsCompanyWrite, type LpsEntryWrite,
} from "@imbc/contracts";
import { api } from "@/lib/api";
export const lpsApi = {
  entry: async (id: string, locale: string, signal?: AbortSignal) => lpsEntryReadSchema.parse(await api(`/v1/lps/entries/${id}?${new URLSearchParams({ locale })}`, { signal })),
  company: async (id: string, locale: string, signal?: AbortSignal) => lpsCompanyReadSchema.parse(await api(`/v1/lps/companies/${id}?${new URLSearchParams({ locale })}`, { signal })),
  entries: async (query: string, signal?: AbortSignal) => lpsListSchema.parse(await api(`/v1/lps/entries?${query}`, { signal })),
  dashboard: async (query: string, signal?: AbortSignal) => lpsDashboardSchema.parse(await api(`/v1/lps/dashboard?${query}`, { signal })),
  companies: async (query: string, signal?: AbortSignal) => lpsCompanyListSchema.parse(await api(`/v1/lps/companies?${query}`, { signal })),
  saveCompany: async (id: string | null, input: LpsCompanyWrite) => lpsCompanyReadSchema.parse(await api(`/v1/lps/companies${id ? `/${id}` : ""}`, { method: id ? "PUT" : "POST", json: input })),
  saveEntry: async (id: string | null, input: LpsEntryWrite) => lpsEntryReadSchema.parse(await api(`/v1/lps/entries${id ? `/${id}` : ""}`, { method: id ? "PUT" : "POST", json: input })),
  deleteCompany: (id: string) => api<void>(`/v1/lps/companies/${id}`, { method: "DELETE" }),
  deleteEntry: (id: string) => api<void>(`/v1/lps/entries/${id}`, { method: "DELETE" }),
};
