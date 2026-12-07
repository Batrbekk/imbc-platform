import type { RequestSection } from "./request-sections";
import { can } from "@imbc/contracts";
import { createContext, useContext } from "react";

import type { Me } from "@/lib/session";

import { allowed } from "./client";

export type OpenProfileRequest = (profileId: string, section?: RequestSection | null) => void;

export const ProfileRequestContext = createContext<OpenProfileRequest | null>(null);

/** Открыть шторку запроса производителю; `null` — действие этой роли не предлагается (GEN-08). */
export function useProfileRequest() {
  return useContext(ProfileRequestContext);
}

/** Оператор с допуском к переписке (MFA, ответственность, NDA) и правом `operator_request.send`. */
export function canSendProfileRequest(me: Me | undefined) {
  return !!me && allowed(me) && me.user.role === "operator" && can("operator", "operator_request.send") !== null;
}
