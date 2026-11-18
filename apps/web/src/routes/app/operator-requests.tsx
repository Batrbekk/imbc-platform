import { RequestsPage } from "@/features/operator-requests/page";
export function OperatorImbcRequestsPage() {
  return <RequestsPage family="imbc" audience="operator" />;
}
export function OperatorManufacturerRequestsPage() {
  return <RequestsPage family="manufacturer" audience="operator" />;
}
export function StaffImbcRequestsPage() {
  return <RequestsPage family="imbc" audience="staff" />;
}
export function StaffManufacturerRequestsPage() {
  return <RequestsPage family="manufacturer" audience="staff" />;
}
export function ManufacturerRequestsPage() {
  return <RequestsPage family="manufacturer" audience="manufacturer" />;
}
export { RequestReconciliationPage } from "@/features/operator-requests/reconciliation";
