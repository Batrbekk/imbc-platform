import { z } from "zod";
import { useParams } from "react-router";
import { AgarCdpPage } from "@/features/agar-cdp/page";
import { Failure } from "@/features/agar-cdp/feedback";
import { ApiError } from "@/lib/api";
export function Component() {
  const { profileId } = useParams();
  return z.uuid().safeParse(profileId).success ? (
    <AgarCdpPage profileId={profileId!} />
  ) : (
    <Failure error={new ApiError(404, "not_found", "")} />
  );
}
