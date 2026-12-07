import { SECTION_KINDS, type SectionKind } from "@imbc/contracts";

// OPR-26: the nine profile cards in the prototype map back to questionnaire sections on the server.
export const REQUEST_CARDS = {
  main_information: "main_information", category: "main_information", about: "main_information",
  legal: "main_information", eondiris: "main_information", products: "products",
  documents: "documents", contacts: "contacts", production: "production",
} as const satisfies Record<string, SectionKind>;
export type RequestCard = keyof typeof REQUEST_CARDS;
export type RequestSection = SectionKind | RequestCard;
export const isRequestCard = (s: string): s is RequestCard => Object.hasOwn(REQUEST_CARDS, s);
export function requestSection(s: string | null): RequestSection | null {
  return s && isRequestCard(s) ? s : SECTION_KINDS.find((k) => k === s) ?? null;
}
