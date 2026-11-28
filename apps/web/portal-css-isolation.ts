// Изоляция стилей прототипа от Tailwind 4 (спека дизайна портала, 5.1; решение 14, инвариант I2).
//
// utilities.css прототипа — предсобранный Tailwind 3 без слоя. Его сброс `*, ::before, ::after { --tw-…: … }`
// и утилиты пишут и читают пользовательские свойства --tw-*, которые Tailwind 4 приложения использует
// по-другому: правило без слоя сильнее слоёных утилит Tailwind 4 и сбрасывает их --tw-ring-shadow, --tw-shadow,
// --tw-translate-*. Поэтому в стилях прототипа --tw- переименовывается в --ptw- — одинаково в объявлениях и в var().
//
// Скопированные файлы src/portal/styles/*.css побайтно совпадают с прототипом (SHA-256 в SOURCE.json), поэтому
// переименование делается при сборке. Хук transform плагина Vite их не видит: Vite встраивает @import из
// portal.css через postcss-import, читая файлы напрямую. Плагин PostCSS работает после встраивания и по
// `source.input.file` каждой декларации знает, из какого файла она пришла; другие файлы он не трогает.
// В режиме разработки (vite dev) путь тот же: CSS проходит через тот же PostCSS. Проверка собранного CSS —
// scripts/portal-css-isolation.test.mjs.
import { sep } from "node:path";

const PROTOTYPE_STYLES = "/src/portal/styles/";

interface Declaration {
  prop: string;
  value: string;
  source?: { input: { file?: string } };
}

const rename = (text: string) => text.replaceAll("--tw-", "--ptw-");

export function isPrototypeStylesheet(file: string | undefined): boolean {
  if (!file) return false;
  const path = file.split(sep).join("/");
  return path.includes(PROTOTYPE_STYLES) && path.endsWith(".css");
}

export function portalCssIsolation() {
  return {
    postcssPlugin: "imbc-portal-css-isolation",
    Declaration(decl: Declaration) {
      if (!isPrototypeStylesheet(decl.source?.input.file)) return;
      if (!decl.prop.includes("--tw-") && !decl.value.includes("--tw-")) return;
      decl.prop = rename(decl.prop);
      decl.value = rename(decl.value);
    },
  };
}
