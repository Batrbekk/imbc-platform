import type { HTMLAttributes, ReactNode } from "react";

/**
 * Фоновое обновление уже показанного содержимого (замечания IMBC 03.12.2026): разметка не меняется, сверху бежит тонкая
 * полоса, `dim` приглушает содержимое до 0,6. Обе подсказки появляются через 200 мс (`overrides.css`), поэтому быстрый
 * ответ не мигает. Первая загрузка — скелетоны (`skeleton.tsx`), а не эта обёртка.
 */
export function Refreshing({
  busy,
  dim = false,
  className,
  children,
  ...rest
}: { busy: boolean; dim?: boolean; children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...rest}
      className={className ? `refresh-region ${className}` : "refresh-region"}
      data-refreshing={busy || undefined}
      data-refresh-dim={dim || undefined}
      aria-busy={busy || undefined}
    >
      {busy ? <span className="refresh-bar" aria-hidden="true" /> : null}
      {children}
    </div>
  );
}
