// The immutable pre-stage7 files assert an exhaustive access rule for every then-existing file purpose.
// These names are the FILE_PURPOSES at the archived source revision 6d66e787. Keep HEAD outside this boundary.
export * from "../../../../packages/contracts/dist/index.js";
export type FilePurpose =
  | "organisation_chart"
  | "cv"
  | "unified_register_extract"
  | "conformity_certificate"
  | "production_photo"
  | "certificate_file"
  | "document_file"
  | "site_survey_report"
  | "due_diligence_report"
  | "enhanced_due_diligence_report"
  | "operator_visit_file"
  | "technical_requirements"
  | "agar_cdp_report"
  | "organisation_chart_sample"
  | "export";
