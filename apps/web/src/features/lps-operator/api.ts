import { lpsOperatorDashboardSchema,lpsOperatorEntrySchema,lpsOperatorListSchema, lpsProjectListSchema, lpsProjectOverviewSchema, lpsOperatorProjectSchema } from "@imbc/contracts";
import { api } from "@/lib/api";
export const lpsOperatorApi={
  entries:async(query:string,signal?:AbortSignal)=>lpsOperatorListSchema.parse(await api(`/v1/lps/operator/entries?${query}`,{signal})),
  dashboard:async(query:string,signal?:AbortSignal)=>lpsOperatorDashboardSchema.parse(await api(`/v1/lps/operator/dashboard?${query}`,{signal})),
  entry:async(id:string,locale:string,signal?:AbortSignal)=>lpsOperatorEntrySchema.parse(await api(`/v1/lps/operator/entries/${id}?${new URLSearchParams({locale})}`,{signal})),
};

export const lpsProjectsApi={
  entries:async(query:string,signal?:AbortSignal)=>lpsProjectListSchema.parse(await api(`/v1/lps/operator/projects?${query}`,{signal})),
  dashboard:async(query:string,signal?:AbortSignal)=>lpsProjectOverviewSchema.parse(await api(`/v1/lps/operator/projects/overview?${query}`,{signal})),
  entry:async(id:string,locale:string,signal?:AbortSignal)=>lpsOperatorProjectSchema.parse(await api(`/v1/lps/operator/projects/${encodeURIComponent(id)}?${new URLSearchParams({locale})}`,{signal})),
};
