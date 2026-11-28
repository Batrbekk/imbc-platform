import {
  can, catalogDownloadContext, catalogInternalCompanySchema,
  catalogObserverCompanySchema, catalogPublicCompanySchema, companyPageSchema,
} from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useParams } from "react-router";
import { useLocale, useTranslations } from "use-intl";

import { PageTitle } from "@/components/app/page-title";
import { readCatalog, useCatalogSessionInvalidated } from "@/features/catalog-downloads/session-proof";
import { companyNames, internalProfileName } from "@/features/company-profile/profile-data";
import { ProfileError, ProfileLoading, ProfileNotFound, ProfilePage } from "@/features/company-profile/profile-page";
import { ApiError } from "@/lib/api";
import { meKey, useMe } from "@/lib/session";

/**
 * Страница компании из каталога, только для чтения (OPR-09, OPR-10, OPR-11). Данные — строка проекции
 * видимых профилей; права решает сервер, интерфейс только прячет focal point без `focal_point.read`
 * (GEN-08, GEN-13). Ссылка «Производители» в крошках возвращает фильтры, с которыми открыли страницу. Вывод — рамка профиля
 * (`features/company-profile`, OP-03); чтение и права остаются здесь.
 */
export function CompanyPage() {
  const t = useTranslations("company");
  const locale = useLocale();
  const { profileId = "" } = useParams();
  const client = useQueryClient();
  const me = useMe({ revalidateSensitiveView: true });
  const invalidated = useCatalogSessionInvalidated(client);
  const halted = invalidated && me.isSuccess && me.fetchStatus === "idle";
  const session = me.isSuccess && me.fetchStatus === "idle" && !invalidated ? me.data : undefined;
  const role = session?.user.role;
  const identity = session?.gates.mfa && session.gates.responsibility && !session.gates.initialNdaRequired &&
    role && can(role, "catalog.search") &&
    session.user.organizationType === (role === "operator" || role === "observer" ? role : "imbc")
    ? catalogDownloadContext(session.user) : null;
  const proof = client.getQueryState(meKey)?.dataUpdateCount ?? 0;
  const { state } = useLocation();
  const from: unknown = (state as { from?: unknown } | null)?.from;
  const back = `/catalog${typeof from === "string" && from.startsWith("?") ? from : ""}`;

  const cardKey = ["company", profileId, identity, proof] as const;
  const result = useQuery({
    queryKey: cardKey,
    enabled: identity !== null,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (identity === null) throw new DOMException("Catalog session is not current", "AbortError");
      const data = await readCatalog<unknown>(client, { identity, proof }, `/v1/catalog/companies/${encodeURIComponent(profileId)}`, signal);
      const card = !data || typeof data !== "object" || !("contractVersion" in data)
        ? companyPageSchema.parse(data)
        : role === "observer" ? catalogObserverCompanySchema.parse(data)
        : role === "operator" ? catalogPublicCompanySchema.parse(data)
        : catalogInternalCompanySchema.parse(data);
      const expected = profileId.toLowerCase();
      if (card.profileId.toLowerCase() !== expected ||
          ("published" in card && card.published && card.published.profileId.toLowerCase() !== expected))
        throw new ApiError(404, "not_found", "Company does not match the requested profile");
      return card;
    },
  });
  const read = identity !== null && result.isSuccess && result.fetchStatus === "idle" ? result.data : undefined;
  const internal = read && "view" in read && read.view === "internal" ? read : undefined;
  const company = read && "view" in read && read.view === "internal" ? read.published : read;
  // 400 — id в адресе не uuid: для пользователя это тоже «не найдено», повтор не поможет.
  const notFound = (session !== undefined && identity === null) ||
    (result.error instanceof ApiError && (result.error.status === 404 || result.error.status === 400));

  const onCardUnavailable = () => void client.resetQueries({ queryKey: cardKey, exact: true });
  // Без обёртки: `section[data-screen="OP-03"]` — прямой потомок `#view-final`, как в прототипе (во всю ширину содержимого).
  return (
    <>
      <PageTitle title={company ? companyNames(company, locale)[0] : internal ? internalProfileName(internal) ?? t("title") : t("title")} />
      {company || internal ? (
        <ProfilePage company={company ?? undefined} internal={internal} session={session} back={back} onCardUnavailable={onCardUnavailable} />
      ) : notFound ? (
        <ProfileNotFound />
      ) : halted || result.isError ? (
        <ProfileError onRetry={() => void (halted ? me.refetch() : result.refetch())} />
      ) : (
        <ProfileLoading />
      )}
    </>
  );
}
