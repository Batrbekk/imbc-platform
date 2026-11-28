#!/usr/bin/env node
// Один фреймворк на класс (спека дизайна портала, 5.1): Tailwind 4 приложения не должен выпускать
// ни одного класса, который определяет скопированный из прототипа utilities.css (Tailwind 3, без слоя).
// Скрипт выводит список классов из utilities.css и пишет его в apps/web/src/portal/tw4-exclusions.css
// как `@source not inline("…")`; index.css импортирует этот файл. Файл генерируется, вручную не правится.
//
//   node scripts/portal-tw4-exclusions.mjs           — перезаписать файл
//   node scripts/portal-tw4-exclusions.mjs --stdout  — вывести содержимое, файл не трогать
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const utilitiesPath = join(root, 'apps/web/src/portal/styles/utilities.css');
export const exclusionsPath = join(root, 'apps/web/src/portal/tw4-exclusions.css');

/** Убирает комментарии CSS. */
export function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Обходит блоки CSS: для каждого блока вызывает visit(prelude, declarations, parents), где prelude —
 * селектор или @-правило (`@media …`, `@property --x`), declarations — собственный текст блока без
 * вложенных блоков, parents — прелюдии объемлющих блоков снаружи внутрь (`@layer utilities`, `@media …`,
 * а при вложенном CSS — и селекторы). Строки в кавычках учитываются: `{`, `}`, `;` внутри них не считаются.
 */
export function walkRules(css, visit) {
  const text = stripComments(css);
  const stack = [{ prelude: null, own: '' }];
  let start = 0;
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '\\') {
      i++;
    } else if (ch === '{') {
      stack.push({ prelude: text.slice(start, i).trim(), own: '' });
      start = i + 1;
    } else if (ch === '}') {
      const frame = stack.pop();
      if (stack.length === 0) throw new Error(`лишняя } в позиции ${i}`);
      frame.own += text.slice(start, i);
      visit(frame.prelude, frame.own, stack.slice(1).map((f) => f.prelude));
      start = i + 1;
    } else if (ch === ';') {
      // Конец декларации или @import: следующая прелюдия начинается после `;`.
      stack[stack.length - 1].own += text.slice(start, i + 1);
      start = i + 1;
    }
  }
  if (stack.length !== 1) throw new Error('незакрытая {');
}

/** Правила со стилями (не @-правила, вне @keyframes): visit(selector, declarations, atRules). */
export function walkStyleRules(css, visit) {
  walkRules(css, (prelude, own, parents) => {
    if (prelude.startsWith('@')) return;
    if (parents.some((p) => p.startsWith('@keyframes'))) return;
    visit(prelude, own, parents);
  });
}

/** Снимает экранирование CSS-идентификатора: `\31 ` → `1`, `\/` → `/`. */
export function unescapeIdent(ident) {
  return ident.replace(/\\([0-9a-fA-F]{1,6}\s?|[\s\S])/g, (_, esc) =>
    /^[0-9a-fA-F]/.test(esc) ? String.fromCodePoint(parseInt(esc.trim(), 16)) : esc,
  );
}

const CLASS_TOKEN = /\.((?:\\[0-9a-fA-F]{1,6}\s?|\\[\s\S]|[A-Za-z0-9_-])+)/g;

/**
 * Имена классов (без экранирования, с префиксами вариантов как записано) из селектора.
 * Точка вне идентификатора в селекторах utilities.css встречается только перед классом:
 * в атрибутных селекторах ([type='search'], [hidden="until-found"]) точек нет.
 */
export function classesInSelector(selector) {
  return [...selector.matchAll(CLASS_TOKEN)].map((m) => unescapeIdent(m[1]));
}

/** Все классы, которые определяет utilities.css, по порядку первого появления. */
export function utilityClasses(css) {
  const seen = new Set();
  walkStyleRules(css, (selector) => {
    for (const cls of classesInSelector(selector)) seen.add(cls);
  });
  return [...seen];
}

export function render(classes) {
  for (const cls of classes) {
    if (/["\\{}]/.test(cls)) throw new Error(`класс не выражается через @source not inline(): ${cls}`);
  }
  const lines = classes.map((cls) => `@source not inline("${cls}");`);
  return [
    '/* Сгенерировано scripts/portal-tw4-exclusions.mjs из src/portal/styles/utilities.css — вручную не править.',
    '   Tailwind 4 приложения не выпускает классы, которые уже определяет скопированный utilities.css прототипа',
    '   (Tailwind 3, без слоя): у каждого класса один источник стилей (спека дизайна портала, 5.1).',
    `   Классов: ${classes.length}. Проверка синхронности — apps/web/test/portal-tw4-exclusions.test.ts,`,
    '   проверка собранного CSS — scripts/portal-css-isolation.test.mjs. */',
    ...lines,
    '',
  ].join('\n');
}

export function generate() {
  return render(utilityClasses(readFileSync(utilitiesPath, 'utf8')));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = generate();
  if (process.argv.includes('--stdout')) process.stdout.write(out);
  else writeFileSync(exclusionsPath, out);
}
