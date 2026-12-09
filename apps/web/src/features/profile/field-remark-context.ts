import type { ReviewFieldTarget } from "@imbc/contracts";
import {createContext, useContext} from "react";

export const FieldNotes=createContext<ReadonlyMap<string,string>|undefined>(undefined);
export function useFieldRemarkLookup(){ return useContext(FieldNotes); }

export const CompactReviewNotes = createContext(false);

/** In the review only: a field uses the same target as the saved remark and its accordion item. */
export const ContactReviewControls = createContext<{
  target: (formPath: string) => ReviewFieldTarget | undefined;
  reveal: (field: ReviewFieldTarget) => void;
  add?: (field: ReviewFieldTarget) => void;
} | null>(null);
