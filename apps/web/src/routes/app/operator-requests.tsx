import { Navigate, useLocation, useSearchParams } from "react-router";
import { InboxPage } from "@/features/portal-inquiries/page";
function MailboxRoute({
  family,
  audience,
}: {
  family: "imbc" | "manufacturer";
  audience: "operator" | "staff" | "manufacturer";
}) {
  const [params] = useSearchParams(),
    location = useLocation();
  // IMBC-18 / NOT-32: the IMBC General Director reads the SME mailbox without writing; the earlier register is gone.
  const role = audience === "staff" ? "expert" : audience;
  // Owner's decision 30.11.2026 (delta v1.4): «Прежние обращения» are gone. The earlier requests are threads of the
  // mailbox (bridged by migration 0065, visible to their participants), so `?archive=1` opens the mailbox.
  if (params.has("archive")) {
    const next = new URLSearchParams(params);
    next.delete("archive");
    const query = next.toString();
    return <Navigate to={location.pathname + (query ? "?" + query : "")} replace state={location.state} />;
  }
  return <InboxPage audience={role} initialKind={family} />;
}
export function OperatorImbcRequestsPage() {
  return <MailboxRoute family="imbc" audience="operator" />;
}
export function OperatorManufacturerRequestsPage() {
  return <MailboxRoute family="manufacturer" audience="operator" />;
}
export function StaffImbcRequestsPage() {
  return <MailboxRoute family="imbc" audience="staff" />;
}
export function StaffManufacturerRequestsPage() {
  return <MailboxRoute family="manufacturer" audience="staff" />;
}
export function ManufacturerRequestsPage() {
  return <MailboxRoute family="manufacturer" audience="manufacturer" />;
}
export { RequestReconciliationPage } from "@/features/operator-requests/reconciliation";
