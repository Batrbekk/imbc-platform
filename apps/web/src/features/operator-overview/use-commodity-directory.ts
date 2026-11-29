import { dictionaryChoicesPageSchema, type DictionaryChoice } from "@imbc/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale } from "use-intl";
import { readCatalog, type CatalogAuthority } from "@/features/catalog-downloads/session-proof";

/** Operator-safe active choices (OPR-02), including product types not used by a visible company yet. */
export function useCommodityDirectory(authority: CatalogAuthority, enabled: boolean) {
  const client = useQueryClient();
  const locale = useLocale();
  return useQuery({
    queryKey: ["catalog", authority.identity, authority.proof, "overview-type-directory", locale],
    enabled,
    staleTime: 60_000,
    gcTime: 0,
    retry: false,
    queryFn: async ({signal}) => {
      const choices: DictionaryChoice[] = [];
      const pageSize = 100;
      let expectedTotal: number | undefined;
      for (let page=1;;page++) {
        const params = new URLSearchParams({lang:locale, page:String(page), pageSize:String(pageSize)});
        const data = dictionaryChoicesPageSchema.parse(await readCatalog(client, authority, "/v1/dictionaries/commodity_type/choices?"+params, signal));
        if (expectedTotal === undefined) expectedTotal=data.total;
        if (data.page!==page || data.pageSize!==pageSize || expectedTotal!==data.total ||
            data.items.length!==Math.min(pageSize,expectedTotal-choices.length)) throw new Error("Incomplete commodity directory");
        choices.push(...data.items);
        if (choices.length===expectedTotal) {
          if(new Set(choices.map(item=>item.code)).size!==expectedTotal) throw new Error("Duplicate commodity code");
          return choices;
        }
      }
    }
  });
}
