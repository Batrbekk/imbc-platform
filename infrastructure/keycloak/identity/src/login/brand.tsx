import markSource from "../brand/imbc-mark.svg?raw";
import wordmarkSource from "../brand/imbc-wordmark.svg?raw";

/**
 * Логотип IMBC (NFR-15) — тот же компонент, что в приложении (apps/web/src/portal/ui/brand.tsx; сверяет
 * apps/web/test/auth-frame-parity.test.ts). Тема — отдельный пакет со своим контекстом сборки Docker, поэтому
 * файлы знака и надписи лежат здесь побайтными копиями (src/brand/*.svg из apps/web/src/assets/brand/, сверяет
 * scripts/identity-theme-styles.test.mjs) и рисуются встроенным `<svg>` с fill="currentColor".
 * Оба элемента декоративные (`aria-hidden`): имя логотипа даёт обёртка (`role="img"` + `aria-label`).
 */
function parse(source: string) {
  const viewBox = /<svg\b[^>]*\bviewBox="([^"]+)"/.exec(source)?.[1] ?? "0 0 1 1";
  const paths = [...source.matchAll(/<path\b[^>]*\bd="([^"]+)"/g)].map((match) => match[1]!);
  return { viewBox, paths };
}

const MARK = parse(markSource);
const WORDMARK = parse(wordmarkSource);

function Vector({ art, className }: { art: ReturnType<typeof parse>; className?: string }) {
  return (
    <svg className={className} viewBox={art.viewBox} aria-hidden="true" focusable="false">
      {art.paths.map((d, index) => (
        <path key={index} fill="currentColor" d={d} />
      ))}
    </svg>
  );
}

/** Знак IMBC (шестерня, капля, волны) — для узких мест: шапка портала, мобильная шапка входа. */
export function BrandMark({ className }: { className?: string }) {
  return <Vector art={MARK} className={className} />;
}

/** Надпись «IMBC» логотипа. */
export function BrandWordmark({ className }: { className?: string }) {
  return <Vector art={WORDMARK} className={className} />;
}
