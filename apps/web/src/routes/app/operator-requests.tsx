import { Link, Navigate, useLocation, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { RequestsPage } from "@/features/operator-requests/page";
import { InboxPage } from "@/features/portal-inquiries/page";
import { useMe } from "@/lib/session";
function MailboxRoute({
  family,
  audience,
}: {
  family: "imbc" | "manufacturer";
  audience: "operator" | "staff" | "manufacturer";
}) {
  const [params] = useSearchParams(),
    location = useLocation(),
    me = useMe(),
    t = useTranslations("portalInquiries");
  const role = audience === "staff" ? "expert" : audience;
  if (audience === "staff" && me.isPending) return <p role="status">{t("loading")}</p>;
  const alias = location.pathname.endsWith("/inbox");
  // Owner's decision 30.11.2026 (delta v1.4): «Прежние обращения» are gone. The earlier requests are threads of the
  // mailbox (bridged by migration 0065, visible to their participants), so `?archive=1` opens the mailbox.
  if (
    audience !== "staff" ||
    me.data?.user.role === "expert" ||
    ((alias || params.get("inbox") === "1") && me.data?.user.role !== "director")
  ) {
    if (params.has("archive")) {
      const next = new URLSearchParams(params);
      next.delete("archive");
      const query = next.toString();
      return <Navigate to={location.pathname + (query ? "?" + query : "")} replace state={location.state} />;
    }
    return <InboxPage audience={role} initialKind={family} />;
  }
  // The IMBC General Director has no mailbox of the new section (portal_inquiry_actor): the request register stays.
  return (
    <>
      {me.data?.user.role === role ? (
        <Link
          className="font-medium text-primary hover:underline"
          to={
            role === "operator"
              ? "/operator/requests"
              : role === "manufacturer"
                ? "/manufacturer/requests"
                : "/imbc/requests"
          }
        >
          {t("inbox")}
        </Link>
      ) : null}
      <RequestsPage family={family} audience={audience} />
    </>
  );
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
