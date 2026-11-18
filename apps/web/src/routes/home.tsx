import { useEffect } from "react";
import { useNavigate } from "react-router";

import { PageTitle } from "@/components/app/page-title";
import { SessionStatus } from "@/components/auth/session-status";
import { ApiError } from "@/lib/api";
import { signInDestination } from "@/lib/auth-navigation";
import { useMe } from "@/lib/session";

/** «/» сам ничего не показывает: уводит на вход, к недостающему шагу входа или на стартовую страницу роли. */
export function HomePage() {
  const me = useMe();
  const navigate = useNavigate();
  useEffect(() => {
    if (me.error instanceof ApiError && me.error.status === 401) void navigate("/login", { replace: true });
    else if (me.data) void navigate(signInDestination(me.data), { replace: true });
  }, [me.error, me.data, navigate]);
  return (
    <div className="flex min-h-svh items-center justify-center">
      <PageTitle />
      <SessionStatus
        error={me.isError && !(me.error instanceof ApiError && me.error.status === 401)}
        retry={() => void me.refetch()}
      />
    </div>
  );
}
