import { useLocation } from "react-router";
import { useCallback, useState } from "react";

/** An incoming fragment selects a record; the page still reads it through its existing role-specific detail API. */
export function useLinkedRecord(prefix:string) {
  const {hash,key}=useLocation();
  const match=hash.startsWith('#'+prefix+'=') ? hash.slice(prefix.length+2) : '';
  const id=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(match) ? match : null;
  const [state,set]=useState({key,id});
  if(state.key!==key)set({key,id});
  const select=useCallback((next:string|null)=>set({key,id:next}),[key]);
  return [state.key===key?state.id:id,select] as const;
}
