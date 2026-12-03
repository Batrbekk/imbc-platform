import markSource from "@/assets/brand/imbc-mark.svg?raw";
import wordmarkSource from "@/assets/brand/imbc-wordmark.svg?raw";

/**
 * Логотип IMBC (NFR-15): плоские векторные знак и надпись «IMBC», обведённые по контуру файла заказчика
 * (`src/assets/imbc-logo.png`, потрейс альфа-канала). Источник — файлы `src/assets/brand/*.svg`; здесь они
 * разбираются и рисуются встроенным `<svg>`, чтобы цвет шёл от `color` родителя (`fill="currentColor"`):
 * в `<img>` currentColor не действует. Тема Keycloak держит побайтные копии файлов и такой же компонент
 * (infrastructure/keycloak/identity/src/login/brand.tsx; сверяет apps/web/test/auth-frame-parity.test.ts).
 * Оба элемента декоративные (`aria-hidden`): имя логотипа даёт обёртка (`role="img"` + `aria-label`) или текст рядом.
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
