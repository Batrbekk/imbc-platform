import { lpsOperatorDashboardSchema,lpsOperatorEntrySchema,lpsOperatorListSchema } from "@imbc/contracts";
import { api } from "@/lib/api";
export const lpsOperatorApi={
  entries:async(query:string,signal?:AbortSignal)=>lpsOperatorListSchema.parse(await api(`/v1/lps/operator/entries?${query}`,{signal})),
  dashboard:async(query:string,signal?:AbortSignal)=>lpsOperatorDashboardSchema.parse(await api(`/v1/lps/operator/dashboard?${query}`,{signal})),
  entry:async(id:string,locale:string,signal?:AbortSignal)=>lpsOperatorEntrySchema.parse(await api(`/v1/lps/operator/entries/${id}?${new URLSearchParams({locale})}`,{signal})),
};
