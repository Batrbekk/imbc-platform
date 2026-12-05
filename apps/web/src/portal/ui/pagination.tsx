import { useTranslations } from "use-intl";

import { Choice } from "./choice";
import { Icon } from "./icon";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES } from "./table-layout";
import { usePortalFormat } from "./use-portal-format";

const pageButton =
  "w-7 h-7 inline-flex items-center justify-center rounded-[6px] border border-border bg-white hover:bg-slate-50 disabled:opacity-30";

/**
 * `F.pagination`: диапазон записей, размер страницы и кнопки «назад»/«вперёд». `scope` — область фильтров прототипа.
 *
 * SYS-05 (пакет дизайнера №2, 06.12.2026): при `total = 0` панели нет совсем (ни «0 из 0», ни «1 / 1», ни размера
 * страницы, ни выключенных стрелок, B-35) — место занимает пустое состояние. Смена размера страницы — одно изменение:
 * `onPageSize` сам возвращает на первую страницу. Прежний второй вызов `onPage(1)` строился из того же устаревшего
 * состояния и затирал только что выбранный размер (A-20: после выбора 20 триггер снова показывал 10).
 */
export function Pagination({
  scope = "table",
  page: requestedPage,
  pageSize = DEFAULT_PAGE_SIZE,
  total,
  onPage,
  onPageSize,
}: {
  scope?: string;
  page: number;
  pageSize?: number;
  total: number;
  onPage: (page: number) => void;
  /** Новый размер страницы; вызывающий в том же изменении возвращает список на первую страницу (SYS-05). */
  onPageSize?: (size: number) => void;
}) {
  const t = useTranslations("portal.ui");
  const { number } = usePortalFormat();
  const size = pageSize || DEFAULT_PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, requestedPage), pages); // как в F.pageRows: показываем существующую страницу
  if (!total) return null;
  const range = `${number((page - 1) * size + 1)}–${number(Math.min(page * size, total))}`;
  return (
    <div className="pagination px-4 py-3 border-t border-border flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
      <span className="tabular-nums">{t("recordsRange", { range, total: number(total) })}</span>
      <div className="flex items-center gap-3">
        {onPageSize && <label className="inline-flex items-center gap-1.5">
          {t("perPage")}{" "}
          <Choice
            id={`${scope}-page-size`}
            value={size}
            options={PAGE_SIZES.map((n) => ({ value: n, label: String(n) }))}
            onChange={(value) => onPageSize(Number(value))}
          />
        </label>}
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            data-fa="page"
            data-fv={`${scope}|-1`}
            disabled={page <= 1}
            className={pageButton}
            aria-label={t("previousPage")}
            onClick={() => onPage(page - 1)}
          >
            <Icon name="caret-left" />
          </button>
          <span className="px-2 text-slate-800 font-medium tabular-nums">
            {page} / {pages}
          </span>
          <button
            type="button"
            data-fa="page"
            data-fv={`${scope}|1`}
            disabled={page >= pages}
            className={pageButton}
            aria-label={t("nextPage")}
            onClick={() => onPage(page + 1)}
          >
            <Icon name="caret-right" />
          </button>
        </div>
      </div>
    </div>
  );
}
