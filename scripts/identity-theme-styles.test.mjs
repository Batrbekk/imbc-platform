import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { classesInSelector, walkStyleRules } from './portal-tw4-exclusions.mjs';

// Страницы сервиса идентификации (infrastructure/keycloak/identity) — на стилях утверждённого дизайна портала
// (фаза 0б, задача 5). Тема — отдельный пакет со своим контекстом сборки Docker, поэтому стили, шрифты и знак
// лежат в ней копиями из apps/web/src/portal/; Tailwind и shadcn/ui из пакета убраны, единственный набор
// утилит — скопированный utilities.css прототипа. Скрипт без зависимостей, node_modules темы не нужен.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const webPortal = join(root, 'apps/web/src/portal');
const theme = join(root, 'infrastructure/keycloak/identity');
const themePortal = join(theme, 'src/portal');

const COPIED_STYLES = ['utilities.css', 'tokens.css', 'components.css', 'mobile.css', 'auth.css'];
const IMPORT_ORDER = [
  'fonts/fonts.css',
  'fonts/phosphor-regular.css',
  'styles/utilities.css',
  'styles/tokens.css',
  'styles/components.css',
  'styles/mobile.css',
  'styles/auth.css',
];
const FORBIDDEN_DEPENDENCIES = [
  'tailwindcss',
  '@tailwindcss/vite',
  '@tailwindcss/postcss',
  'tw-animate-css',
  '@fontsource-variable/inter',
  'lucide-react',
  'class-variance-authority',
  'clsx',
  'cn',
  'tailwind-merge',
  'radix-ui',
];

/** Файлы каталога рекурсивно, пути относительно него через `/`. */
function files(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((path) => statSync(join(dir, path)).isFile())
    .map((path) => path.split('\\').join('/'))
    .sort();
}

/** Ожидаемые копии: перечисленные стили, все шрифты, знак. */
function expectedCopies() {
  return [
    ...COPIED_STYLES.map((name) => `styles/${name}`),
    ...files(join(webPortal, 'fonts')).map((name) => `fonts/${name}`),
    'assets/brand.svg',
  ].sort();
}

test('стили, шрифты и знак темы — побайтные копии apps/web/src/portal, лишних файлов нет', () => {
  const expected = expectedCopies();
  const actual = ['styles', 'fonts', 'assets'].flatMap((dir) =>
    files(join(themePortal, dir)).map((name) => `${dir}/${name}`),
  );
  assert.deepEqual(actual.sort(), expected, 'набор файлов src/portal/{styles,fonts,assets} темы');
  for (const name of expected) {
    const source = readFileSync(join(webPortal, name));
    const copy = readFileSync(join(themePortal, name));
    assert.ok(source.equals(copy), `${name} отличается от apps/web/src/portal/${name}: обновите копию (cp -p)`);
  }
});

test('src/portal/portal.css импортирует копии в порядке прототипа и больше ничего не содержит', () => {
  const path = join(themePortal, 'portal.css');
  assert.ok(existsSync(path), 'нет src/portal/portal.css');
  const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const imports = [...css.matchAll(/@import\s+["']\.\/([^"']+)["']\s*;/g)].map((m) => m[1]);
  assert.deepEqual(imports, IMPORT_ORDER);
  assert.equal(css.replace(/@import\s+["'][^"']+["']\s*;/g, '').trim(), '', 'кроме @import в portal.css ничего нет');
});

test('Tailwind, shadcn/ui, lucide и их помощники убраны из пакета и из lock-файла', () => {
  const pkg = JSON.parse(readFileSync(join(theme, 'package.json'), 'utf8'));
  const declared = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const name of FORBIDDEN_DEPENDENCIES) assert.ok(!(name in declared), `в package.json темы есть ${name}`);
  for (const name of Object.keys(declared)) assert.ok(!name.startsWith('@radix-ui/'), `в package.json темы есть ${name}`);

  const lock = JSON.parse(readFileSync(join(theme, 'package-lock.json'), 'utf8'));
  const rootEntry = lock.packages[''];
  assert.deepEqual(rootEntry.dependencies ?? {}, pkg.dependencies ?? {}, 'lock-файл: dependencies как в package.json');
  assert.deepEqual(rootEntry.devDependencies ?? {}, pkg.devDependencies ?? {}, 'lock-файл: devDependencies как в package.json');
  for (const name of FORBIDDEN_DEPENDENCIES) {
    assert.ok(!(`node_modules/${name}` in lock.packages), `в package-lock.json темы остался ${name}`);
  }

  assert.ok(!existsSync(join(theme, 'components.json')), 'components.json shadcn остался');
  assert.ok(!existsSync(join(theme, 'src/components/ui')), 'src/components/ui остался');
  assert.ok(!existsSync(join(theme, 'src/lib/utils.ts')), 'src/lib/utils.ts (cn) остался');
  assert.doesNotMatch(readFileSync(join(theme, 'vite.config.ts'), 'utf8'), /tailwind/i, 'vite.config.ts подключает Tailwind');
});

/** Исходники темы (кроме темы писем и сгенерированного kc.gen.tsx) — .ts, .tsx, .css. */
function sources() {
  return files(join(theme, 'src'))
    .filter((path) => /\.(tsx?|css)$/.test(path) && !path.startsWith('email/') && !path.startsWith('portal/'))
    .map((path) => ({ path, text: readFileSync(join(theme, 'src', path), 'utf8') }));
}

test('в исходниках темы нет импортов shadcn/ui, lucide, Tailwind и cn', () => {
  for (const { path, text } of sources()) {
    assert.doesNotMatch(text, /from\s+["']@\/components\/ui/, `${path}: импорт из @/components/ui`);
    assert.doesNotMatch(text, /from\s+["']@\/lib\/utils["']/, `${path}: импорт cn из @/lib/utils`);
    assert.doesNotMatch(text, /from\s+["'](lucide-react|class-variance-authority|clsx|radix-ui|@radix-ui\/[^"']+)["']/, `${path}: запрещённый импорт`);
    assert.doesNotMatch(text, /@import\s+["'](tailwindcss|tw-animate-css|@fontsource-variable\/inter)/, `${path}: @import Tailwind или шрифта`);
    assert.doesNotMatch(text, /@(theme|custom-variant|apply)\b/, `${path}: директива Tailwind`);
  }
  const main = readFileSync(join(theme, 'src/main.tsx'), 'utf8');
  assert.match(main, /import\s+["']\.\/portal\/portal\.css["']/, 'main.tsx подключает src/portal/portal.css');
});

// Классы, которые определяют скопированные таблицы стилей (и значки Phosphor).
function knownClasses() {
  const known = new Set();
  for (const name of [...COPIED_STYLES.map((n) => `styles/${n}`), 'fonts/phosphor-regular.css']) {
    walkStyleRules(readFileSync(join(webPortal, name), 'utf8'), (selector) => {
      for (const cls of classesInSelector(selector)) known.add(cls);
    });
  }
  return known;
}

/** Конец выражения `{…}` с учётом вложенных скобок и строк; start — индекс после `{`. */
function expressionEnd(text, start) {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const close = text.indexOf(ch, i + 1);
      i = close === -1 ? text.length : close;
    } else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i;
  }
  return text.length;
}

/**
 * Строковые литералы атрибутов className в TSX: `className="…"` и все литералы внутри `className={…}`
 * ("…", '…', статические части `…` без `${}`). Части шаблона, примыкающие к `${…}`, не проверяются (имя
 * собирается во время выполнения), — для значков их заменяет проверка `<Icon name="…">`.
 */
export function classNameLiterals(text) {
  const found = [];
  for (const m of text.matchAll(/className=(?:"([^"]*)"|\{)/g)) {
    if (m[1] !== undefined) {
      found.push(m[1]);
      continue;
    }
    const start = m.index + m[0].length;
    const expr = text.slice(start, expressionEnd(text, start));
    for (const lit of expr.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)) {
      const value = lit[1] ?? lit[2] ?? lit[3];
      if (lit[3] === undefined) found.push(value);
      else found.push(...value.split(/\$\{[^}]*\}/).map((part, index, parts) => {
        // Токены, приклеенные к подстановке, — не целые имена классов.
        let words = part.split(/\s+/);
        if (index > 0) words = words.slice(1);
        if (index < parts.length - 1) words = words.slice(0, -1);
        return words.join(' ');
      }));
    }
  }
  return found;
}

test('каждый класс в className экранов темы определён в скопированных стилях; каждый значок есть в Phosphor', () => {
  const known = knownClasses();
  const tsx = files(join(theme, 'src/login')).filter((p) => p.endsWith('.tsx'));
  assert.ok(tsx.length > 0, 'нет src/login/*.tsx');
  let checked = 0;
  for (const name of tsx) {
    const text = readFileSync(join(theme, 'src/login', name), 'utf8');
    for (const literal of classNameLiterals(text)) {
      for (const cls of literal.split(/\s+/).filter(Boolean)) {
        checked++;
        assert.ok(known.has(cls), `src/login/${name}: класс «${cls}» не определён в src/portal/styles/*.css`);
      }
    }
    for (const m of text.matchAll(/<Icon\s+name="([^"]+)"/g)) {
      assert.ok(known.has(`ph-${m[1]}`), `src/login/${name}: значка «${m[1]}» нет в phosphor-regular.css`);
    }
  }
  assert.ok(checked > 50, `проверено подозрительно мало классов: ${checked}`);
});

test('экраны темы: HTML сервера только через kcSanitize, пароль не уходит из формы, политика пароля не ослаблена', () => {
  const login = files(join(theme, 'src/login'))
    .filter((p) => p.endsWith('.tsx'))
    .map((p) => ({ path: `src/login/${p}`, text: readFileSync(join(theme, 'src/login', p), 'utf8') }));
  const all = [...login, { path: 'src/main.tsx', text: readFileSync(join(theme, 'src/main.tsx'), 'utf8') }];
  for (const { path, text } of all) {
    for (const m of text.matchAll(/dangerouslySetInnerHTML=\{\{\s*__html:\s*([^}]*)\}\}/g)) {
      assert.match(m[1].trim(), /^kcSanitize\(/, `${path}: HTML без kcSanitize`);
    }
    assert.doesNotMatch(text, /\b(fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource)\b|\b(localStorage|sessionStorage)\b/, `${path}: сетевой вызов или хранилище`);
    assert.doesNotMatch(text, /console\.(log|info|debug|warn|error)/, `${path}: вывод в консоль`);
    assert.doesNotMatch(text, /https?:\/\//, `${path}: внешний адрес`);
  }
  const joined = login.map((f) => f.text).join('\n');
  assert.match(joined, /name="password-new"/);
  assert.match(joined, /minLength=\{(?:isNew \? )?12\b/, 'новый пароль: minLength 12');
  assert.match(joined, /password-confirm/);
  assert.match(joined, /setCustomValidity/, 'проверка совпадения паролей');
  assert.match(joined, /Unconfigured identity methods never expose a vendor\/default page/, 'запасная ветка default');
});

test('экраны темы не используют relative-импорты за пределы пакета', () => {
  for (const { path, text } of sources()) {
    for (const m of text.matchAll(/from\s+["'](\.\.?\/[^"']+)["']/g)) {
      const target = join(theme, 'src', dirname(path), m[1]);
      assert.ok(!relative(theme, target).startsWith('..'), `${path}: импорт вне пакета ${m[1]}`);
    }
  }
});
