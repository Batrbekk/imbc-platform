import { useTranslations } from "use-intl";

const line = <span className="skeleton skeleton-line" />;

/** `F.skeletonTable`: заготовка таблицы на время загрузки. */
export function SkeletonTable({ rows = 6, columns = 5 }: { rows?: number; columns?: number }) {
  const t = useTranslations("portal.ui");
  return (
    <div className="imbc-card skeleton-state" role="status" aria-label={t("loading")} aria-busy="true">
      <table className="data-table skeleton-table" aria-hidden="true">
        <tbody>
          {Array.from({ length: rows }, (_, row) => (
            <tr key={row}>
              {Array.from({ length: columns }, (_, column) => (
                <td key={column}>{line}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** `F.skeletonCards`: заготовки карточек на время загрузки. */
export function SkeletonCards({ cards = 3 }: { cards?: number }) {
  const t = useTranslations("portal.ui");
  return (
    <div className="skeleton-grid" role="status" aria-label={t("loading")} aria-busy="true">
      {Array.from({ length: cards }, (_, card) => (
        <div key={card} className="imbc-card skeleton-card" aria-hidden="true">
          {line}
          {line}
          {line}
        </div>
      ))}
    </div>
  );
}

/** Строки-заготовки внутри уже показанной карточки (короткие списки обзора) вместо текста «Загрузка…». */
export function SkeletonLines({ lines = 2 }: { lines?: number }) {
  const t = useTranslations("portal.ui");
  return (
    <div className="skeleton-lines" role="status" aria-label={t("loading")} aria-busy="true">
      {Array.from({ length: lines }, (_, index) => <span key={index} className="skeleton skeleton-line" aria-hidden="true" />)}
    </div>
  );
}
