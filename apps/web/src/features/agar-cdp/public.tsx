import { catalogTier3ProductsSchema, ownProductsSchema, type OwnProfile } from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "use-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useOwnProfileAuthority, useOwnProfileScope } from "@/features/profile/scope";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { readOwnStatuses } from "./api";
import { productName, terminal } from "./data";
import { Failure } from "./feedback";
import { Paging } from "./paging";
import { useState } from "react";
export function OwnAgarCdpStatuses({ profile }: { profile: OwnProfile }) {
  const scope = useOwnProfileScope("agar-cdp");
  if (!scope.allowed) return null;
  return <OwnStatuses key={`${scope.identity}:${profile.profileId}`} profile={profile} />;
}
function OwnStatuses({ profile }: { profile: OwnProfile }) {
  const statusScope = useOwnProfileAuthority("agar-cdp-statuses", profile.profileId),
    productScope = useOwnProfileAuthority("agar-cdp-products", profile.profileId),
    t = useTranslations("agarCdp"),
    locale = useLocale(),
    [offset, setOffset] = useState(0);
  const statuses = useQuery({
    queryKey: [...statusScope.queryKey, "statuses", offset],
    enabled: statusScope.allowed,
    queryFn: ({ signal }) => statusScope.read(signal, () => readOwnStatuses(profile.profileId, offset, signal)),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const products = useQuery({
    queryKey: [...productScope.queryKey, "product-names"],
    enabled: productScope.allowed,
    queryFn: async ({ signal }) =>
      productScope.read(signal, async () => {
        const parsed = ownProductsSchema.safeParse(await api("/v1/profiles/own/sections/products", { signal }));
        if (!parsed.success) throw new ApiError(503, "invalid_response", "");
        return parsed.data.data.lines;
      }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const denied =
    statusScope.authorityDenied || productScope.authorityDenied || [statuses.error, products.error].some(terminal);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("ownTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">{t("ownHint")}</p>
        {denied ? (
          <Failure
            error={new ApiError(403, "forbidden", "")}
            retry={() => {
              void statuses.refetch();
              void products.refetch();
            }}
          />
        ) : statuses.isError ? (
          <Failure error={statuses.error} retry={() => void statuses.refetch()} />
        ) : statuses.isPending ? (
          <p role="status">{t("loading")}</p>
        ) : (
          statuses.data && (
            <>
              {!statuses.data.items.length && <p className="text-sm text-muted-foreground">{t("emptyStatuses")}</p>}
              {products.isError && <Failure error={products.error} retry={() => void products.refetch()} />}
              {statuses.data.items.map((row) => {
                const product = products.data?.find((item) => item.identityId === row.productLineIdentityId);
                return (
                  <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                    <p className="break-words">
                      {products.isPending
                        ? t("loading")
                        : product
                          ? (productName(product, locale) ?? t("removedProduct"))
                          : t("removedProduct")}
                    </p>
                    <div className="flex gap-2">
                      <Badge variant="outline">{t(`kind.${row.kind}`)}</Badge>
                      <Badge>{t(`statuses.${row.status}`)}</Badge>
                    </div>
                  </div>
                );
              })}
              <Paging offset={offset} total={statuses.data.total} disabled={statuses.isFetching} change={setOffset} />
            </>
          )
        )}
      </CardContent>
    </Card>
  );
}
/** IMBC-22: actual allowlisted canonical descriptors, never internal record or report data. */
export function OperatorTier3Products({ value }: { value: unknown }) {
  const me = useMe(),
    locale = useLocale(),
    t = useTranslations("agarCdp"),
    parsed = catalogTier3ProductsSchema.safeParse(value);
  if (
    me.isError ||
    me.data?.user.role !== "operator" ||
    me.data.user.organizationType !== "operator" ||
    !parsed.success ||
    !parsed.data.length
  )
    return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("tier3Title")}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="list-inside list-disc space-y-2 text-sm">
          {parsed.data.map((product) => (
            <li key={product.productLineIdentityId} className="break-words">
              {productName(product, locale) ?? t("removedProduct")}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
