import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { classesInSelector, utilityClasses, walkStyleRules } from './portal-tw4-exclusions.mjs';

// Изоляция стилей прототипа от Tailwind 4 в СОБРАННОМ CSS (спека дизайна портала, 5.1; решение 14).
// Нужна предварительная сборка: `pnpm --filter @imbc/web build` → apps/web/dist/assets/*.css.
//
// I1. Tailwind 4 не выпускает ни одного класса, который определяет utilities.css прототипа: селектор
//     каждого такого класса вне @layer встречается ровно столько раз, сколько в исходных стилях портала,
//     и ни разу не является классом утилиты внутри @layer utilities.
// I2. Стили прототипа не пишут и не читают пользовательские свойства Tailwind 4 (--tw-*): вне @layer нет
//     ни одной декларации или var() с --tw-, вместо них — те же имена с префиксом --ptw-.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'apps/web');
const portal = join(web, 'src/portal');
const assets = join(web, 'dist/assets');

function builtCss() {
  assert.ok(existsSync(assets), 'нет apps/web/dist/assets: сначала pnpm --filter @imbc/web build');
  const files = readdirSync(assets).filter((f) => f.endsWith('.css'));
  assert.ok(files.length > 0, 'в apps/web/dist/assets нет CSS: сначала pnpm --filter @imbc/web build');
  return files.map((f) => readFileSync(join(assets, f), 'utf8')).join('\n');
}

/** Исходные таблицы стилей портала в порядке @import из portal.css. */
function portalSources() {
  const entry = readFileSync(join(portal, 'portal.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...entry.matchAll(/@import\s+["']\.\/([^"']+)["']/g)].map((m) =>
    readFileSync(join(portal, m[1]), 'utf8'),
  );
}

// Правила с префиксными псевдоэлементами (`::-moz-selection`, `::-moz-placeholder`) минификатор сборки
// убирает или сливает по целевым браузерам; в подсчёте вхождений их нет ни с одной стороны.
const isVendorPrefixed = (selector) => /::?-(?:moz|webkit|ms)-/.test(selector);
const isLayered = (parents) => parents.some((p) => p.startsWith('@layer'));
const isUtilitiesLayer = (parents) => parents.some((p) => /^@layer\s+utilities\b/.test(p));

/**
 * Классы, для которых Tailwind 4 выпустил правило. Не считаются:
 * — маркеры групп и соседей: Tailwind 4 выводит их как `:where(.group)`, `:where(.peer\/name)`, это условие
 *   варианта `group-*:`, а не правило для класса `group`;
 * — классы из произвольного варианта: `[.border-b]:pb-2` даёт `.\[\.border-b\]\:pb-2.border-b`, здесь
 *   `border-b` — условие, его имя входит в скобки другого класса того же селектора.
 * Остальные классы селектора (в том числе внутри :where()/:is() и во вложенном CSS вариантов) — утилиты.
 */
function tailwind4Classes(selector, parents) {
  const chain = [...parents.filter((p) => !p.startsWith('@')), selector]
    .join(' ')
    .replace(/:where\(\.(?:group|peer)(?:\\\/[\w-]+)?\)/g, '');
  const tokens = classesInSelector(chain);
  return tokens.filter((cls) => !tokens.some((other) => other !== cls && other.includes('[') && other.includes(cls)));
}

const utilities = readFileSync(join(portal, 'styles/utilities.css'), 'utf8');
const classes = utilityClasses(utilities);

test('I1: классы utilities.css выпускает только прототип, Tailwind 4 — ни один', () => {
  const css = builtCss();
  const wanted = new Set(classes);

  const expected = new Map(classes.map((c) => [c, 0]));
  for (const source of portalSources()) {
    walkStyleRules(source, (selector, _own, parents) => {
      if (isLayered(parents) || isVendorPrefixed(selector)) return;
      for (const cls of classesInSelector(selector)) if (wanted.has(cls)) expected.set(cls, expected.get(cls) + 1);
    });
  }

  const unlayered = new Map(classes.map((c) => [c, 0]));
  const fromTailwind4 = new Set();
  walkStyleRules(css, (selector, _own, parents) => {
    if (isLayered(parents)) {
      if (isUtilitiesLayer(parents)) {
        for (const cls of tailwind4Classes(selector, parents)) if (wanted.has(cls)) fromTailwind4.add(cls);
      }
      return;
    }
    assert.ok(!selector.includes('&'), `вложенное правило вне @layer: ${selector}`);
    if (isVendorPrefixed(selector)) return;
    for (const cls of classesInSelector(selector)) if (wanted.has(cls)) unlayered.set(cls, unlayered.get(cls) + 1);
  });

  assert.deepEqual([...fromTailwind4].sort(), [], 'Tailwind 4 выпустил классы, которые определяет utilities.css');
  const mismatched = classes
    .filter((c) => unlayered.get(c) !== expected.get(c))
    .map((c) => `${c}: в сборке ${unlayered.get(c)}, в исходниках ${expected.get(c)}`);
  assert.deepEqual(mismatched, [], 'число правил вне @layer с классами utilities.css отличается от исходников');
});

test('I2: вне @layer нет свойств --tw-*, стили прототипа пишут и читают --ptw-*', () => {
  const css = builtCss();
  const offending = [];
  const renamed = new Set();
  walkStyleRules(css, (selector, own, parents) => {
    if (isLayered(parents)) return;
    if (/--tw-/.test(own)) offending.push(`${selector} { ${own.trim().slice(0, 120)} }`);
    for (const m of own.matchAll(/--ptw-[\w-]+/g)) renamed.add(m[0]);
  });
  assert.deepEqual(offending.slice(0, 20), [], `правила вне @layer используют --tw- (${offending.length})`);

  const original = new Set([...utilities.matchAll(/--tw-[\w-]+/g)].map((m) => m[0].replace('--tw-', '--ptw-')));
  assert.ok(original.size > 0, 'в utilities.css не найдено ни одного --tw-: проверка ничего не проверяет');
  assert.deepEqual([...renamed].sort(), [...original].sort(), 'набор --ptw-* в сборке не совпадает с --tw-* прототипа');
});

// Временно, пока на телефоне остаётся непереносённая таблица (js/mobile-cards.js прототипа строит карточки только на
// перенесённых экранах): mobile-cards.css прячет `#main-content table` и `#final-overlay table` при ширине до 768px,
// и на остальных страницах строки таблиц не видны совсем. overrides.css возвращает таблицы; перенесённые экраны
// (`/catalog`, `/companies/:id`) таблиц на телефоне не рисуют (apps/web/test/portal-phone-pass.test.tsx), правило на них
// не действует. Правило и эту проверку снимает последний перенос таблицы (фазы 1б–5).
test('таблицы в #main-content и #final-overlay видны при ширине до 768px', () => {
  const css = builtCss();
  const last = new Map();
  walkStyleRules(css, (selector, own, parents) => {
    if (isLayered(parents)) return;
    if (!parents.some((p) => /^@media\b.*(max-width:\s*768px|width\s*<=\s*768px)/.test(p))) return;
    const display = /(?:^|;)\s*display\s*:\s*([^;]+)/.exec(own);
    if (!display) return;
    for (const sel of selector.split(',').map((s) => s.trim())) {
      if (sel === '#main-content table' || sel === '#final-overlay table') last.set(sel, display[1].trim());
    }
  });
  assert.deepEqual(Object.fromEntries(last), { '#main-content table': 'table', '#final-overlay table': 'table' });
});
