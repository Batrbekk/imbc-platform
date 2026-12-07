import type { ExportSubscriptionIdentity, PortalExportSelection } from "@imbc/contracts";
import type { QueryClient } from "@tanstack/react-query";

type Draft = { token: string; owner: ExportSubscriptionIdentity; filters: PortalExportSelection; expires: number };
const drafts = new WeakMap<QueryClient, Draft>();

// Only a single-use token goes into history. A catalogue query can include a company name or private work filters.
export function handOffCatalogueSelection(client: QueryClient, owner: ExportSubscriptionIdentity, filters: PortalExportSelection) {
  const token = crypto.randomUUID();
  const draft: Draft = { token, owner, filters, expires: Date.now() + 60_000 };
  drafts.set(client, draft);
  setTimeout(() => dropCatalogueSelection(client, token), 60_000);
  return token;
}
export function catalogueSelection(client: QueryClient, token: unknown, owner: ExportSubscriptionIdentity) {
  const draft = drafts.get(client);
  if (!draft || draft.token !== token || draft.expires < Date.now() ||
      owner.expectedAccountId !== draft.owner.expectedAccountId || owner.expectedOrganizationId !== draft.owner.expectedOrganizationId) return;
  return draft.filters;
}
export function dropCatalogueSelection(client: QueryClient, token: unknown) {
  if (drafts.get(client)?.token === token) drafts.delete(client);
}
