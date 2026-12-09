import {createContext, useContext} from "react";

export const FieldNotes=createContext<ReadonlyMap<string,string>|undefined>(undefined);
export function useFieldRemarkLookup(){ return useContext(FieldNotes); }

export const CompactReviewNotes = createContext(false);
