import { useTranslations } from "use-intl";
const actions: Record<string, string> = {
  "lps.edit": "lpsEdit",
  "lps.read": "lpsRead",
  "profile.read": "profileViewed",
  "profile.verify": "profileVerified",
  "site_survey.created": "surveyCompleted",
  "auth.sign_in": "signIn",
  "auth.sign_out": "signOut",
  "auth.gate_denied": "accessDenied",
  // P1-08: a refused page or API call, whatever it tried (the API projects it as one access event).
  "access.denied": "accessDenied",
  company_page_opened: "profileViewed",
  "account.invited": "accountInvited",
  "catalog.export": "catalogueExported",
  "catalog.search": "catalogSearch",
  "file.downloaded": "documentDownloaded",
  "profile.submit": "revisionSubmitted",
  "reference.loaded": "referenceUpdated",
  "dashboard.read": "recordViewed",
  "dashboard.director_summary": "directorSummary",
  "inquiry.created": "inquirySent",
  "imbc_request.sent": "inquirySent",
  "operator_request.sent": "inquirySent",
  "operator_request.replied": "inquiryReplyReceived",
  "imbc_request.answered": "inquiryReplyReceived",
  "audit.read": "auditRead",
  "audit.export": "auditExport",
  "lps.read_open_projects": "lpsRead",
  "lps.dashboard": "lpsDashboard",
  "auth.login": "signIn",
  "auth.logout": "signOut",
};
export function useAuditLabels() {
  const t = useTranslations("directorAudit"),
    r = useTranslations("roles");
  return {
    action: (code: string) =>
      code === "unclassified"
        ? t("unknownAction")
        : actions[code] && t.has("action." + actions[code])
          ? t("action." + actions[code])
          : /^[a-z_]+(\.[a-z_]+)+$/.test(code) && t.has("actionCode." + code.replaceAll(".", "_"))
            ? t("actionCode." + code.replaceAll(".", "_"))
            : t("recorded", { value: code }),
    role: (role: string | null) => (role && role !== "unknown" && r.has(role) ? r(role) : t("unknownRole")),
    object: (type: string) =>
      type === "lps_entry"
        ? t("type.lpsEntry")
        : /^[a-z_]+$/.test(type) && t.has("type." + type)
          ? t("type." + type)
          : t("recordedObject", { value: type }),
    field: (code: string) => (t.has("field." + code) ? t("field." + code) : code),
    value: (value: string | null) => (value === null ? "—" : t.has("values." + value) ? t("values." + value) : value),
    /**
     * A-23 (ADM-12, OBS-S09b): a stored value in the reader's language — a role, an event, a level or a dictionary state —
     * instead of its key. An address, a number or an identifier stays as recorded.
     */
    fieldValue: (field: string, value: string | number | boolean | null, number: (value: number) => string) => {
      if (value === null) return "—";
      if (typeof value === "boolean") return t("values." + String(value));
      if (typeof value === "number") return number(value);
      if (field === "role") return r.has(value) ? r(value) : value;
      if (field === "requestedAction") return actions[value] && t.has("action." + actions[value]) ? t("action." + actions[value]) : value;
      if ((field === "tier" || field === "selected") && /^tier_[123]$/.test(value)) return "Tier " + value.slice(5);
      return t.has("values." + value) ? t("values." + value) : value;
    },
  };
}
