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
// Рамка экранов входа IMBC (NFR-15, редизайн 03.12.2026): свой файл приложения (не копия прототипа), apps/web/src/portal/.
const AUTH_LAYOUT = 'auth-layout.css';
// Логотип IMBC: знак, надпись и полный логотип — apps/web/src/assets/brand/ → src/brand/ темы.
const webBrand = join(root, 'apps/web/src/assets/brand');
const themeBrand = join(theme, 'src/brand');
const BRAND_FILES = ['imbc-logo.svg', 'imbc-mark.svg', 'imbc-wordmark.svg'];
const IMPORT_ORDER = [
  'fonts/fonts.css',
  'fonts/phosphor-regular.css',
  'styles/utilities.css',
  'styles/tokens.css',
  'styles/components.css',
  'styles/mobile.css',
  'styles/auth.css',
  AUTH_LAYOUT,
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
    'assets/auth-gear.svg',
    'assets/auth-mechanism.svg',
    ...['tco.png', 'kpo.png', 'ncoc.svg', 'silleno.png', 'kmg.png', 'kko.png'].map(name => 'assets/partners/' + name),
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
  for (const name of [AUTH_LAYOUT, 'auth-partners.css', 'auth-partners.tsx']) {
    assert.ok(readFileSync(join(webPortal, name)).equals(readFileSync(join(themePortal, name))), name + ' отличается от apps/web/src/portal');
  }
});

test('логотип IMBC темы — побайтные копии apps/web/src/assets/brand, плоские: currentColor, без градиентов и растра', () => {
  assert.deepEqual(files(themeBrand), BRAND_FILES, 'набор файлов src/brand темы');
  assert.deepEqual(files(webBrand), BRAND_FILES, 'набор файлов apps/web/src/assets/brand');
  for (const name of BRAND_FILES) {
    const source = readFileSync(join(webBrand, name));
    assert.ok(source.equals(readFileSync(join(themeBrand, name))), `src/brand/${name} отличается от apps/web/src/assets/brand/${name}`);
    const svg = source.toString('utf8');
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+"/, `${name}: корень svg с viewBox`);
    const fills = [...svg.matchAll(/\bfill="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(fills.length > 0 && fills.every((fill) => fill === 'currentColor'), `${name}: заливка только currentColor`);
    assert.doesNotMatch(svg, /<(linearGradient|radialGradient|filter|image|pattern|mask|style|script)\b|\bstroke=|\bstyle=|href=/, `${name}: градиент, растр, тень или стиль`);
  }
});

test('адрес поддержки темы — побайтная копия apps/web/src/portal/auth/support.ts (одна правка адреса)', () => {
  const source = readFileSync(join(root, 'apps/web/src/portal/auth/support.ts'));
  const copy = join(theme, 'src/login/support.ts');
  assert.ok(existsSync(copy), 'нет src/login/support.ts');
  assert.ok(source.equals(readFileSync(copy)), 'src/login/support.ts отличается от apps/web/src/portal/auth/support.ts: обновите копию (cp -p)');
  assert.match(source.toString('utf8'), /^export const SUPPORT_EMAIL = "[^"@\s]+@[^"@\s]+";$/m, 'SUPPORT_EMAIL — один адрес');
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
  for (const name of [...COPIED_STYLES.map((n) => `styles/${n}`), AUTH_LAYOUT, 'fonts/phosphor-regular.css']) {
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

/** Исходники пакета для проверок кода: все .ts и .tsx в src, кроме сгенерированного kc.gen.tsx и темы писем. */
function codeSources() {
  return files(join(theme, 'src'))
    .filter((path) => /\.tsx?$/.test(path) && !path.startsWith('email/') && path !== 'kc.gen.tsx')
    .map((path) => ({ path: `src/${path}`, text: readFileSync(join(theme, 'src', path), 'utf8') }));
}

// Единственная допустимая форма вывода HTML: объект прямо в атрибуте, kcSanitize — прямо внутри __html.
const SANITIZED_SINK = /^dangerouslySetInnerHTML=\{\{\s*__html:\s*kcSanitize\(/;

/** Места вывода HTML, нарушающие форму SANITIZED_SINK: [{ path, line, snippet }]. */
export function unsafeHtmlSinks(sources) {
  const found = [];
  for (const { path, text } of sources) {
    for (const m of text.matchAll(/dangerouslySetInnerHTML/g)) {
      const rest = text.slice(m.index);
      if (!SANITIZED_SINK.test(rest)) {
        const line = text.slice(0, m.index).split('\n').length;
        found.push({ path, line, snippet: rest.slice(0, 60).split('\n')[0] });
      }
    }
    for (const m of text.matchAll(/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write/g)) {
      found.push({ path, line: text.slice(0, m.index).split('\n').length, snippet: m[0] });
    }
  }
  return found;
}

test('HTML сервера выводится только как dangerouslySetInnerHTML={{ __html: kcSanitize(…) }} — в любом файле src', () => {
  const sources = codeSources();
  const sinks = sources.reduce((n, { text }) => n + (text.match(/dangerouslySetInnerHTML/g) ?? []).length, 0);
  assert.ok(sinks >= 4, `мест вывода HTML подозрительно мало: ${sinks}`);
  assert.deepEqual(unsafeHtmlSinks(sources), [], 'HTML без kcSanitize в литеральной форме');
  // Проверка самой проверки: каждая из этих форм должна считаться нарушением.
  for (const bad of [
    '<p dangerouslySetInnerHTML={html} />',
    '<p dangerouslySetInnerHTML={{ __html: value }} />',
    '<p dangerouslySetInnerHTML={{ __html: value ?? kcSanitize(x) }} />',
    'node.innerHTML = value;',
  ]) {
    assert.equal(unsafeHtmlSinks([{ path: 'new-file.tsx', text: bad }]).length, 1, bad);
  }
});

/** Открывающий JSX-тег компонента `name`, у которого есть атрибут `attr` (без вложенных `>` в выражениях). */
function jsxElements(text, name) {
  return [...text.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'g'))].map((m) => m[0]);
}

test('экраны темы: пароль не уходит из формы, политика пароля не ослаблена, запасной экран на месте', () => {
  const sources = codeSources();
  for (const { path, text } of sources.filter((s) => (s.path.startsWith('src/login/') && s.path.endsWith('.tsx')) || s.path === 'src/main.tsx')) {
    assert.doesNotMatch(text, /\b(fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource)\b|\b(localStorage|sessionStorage)\b/, `${path}: сетевой вызов или хранилище`);
    assert.doesNotMatch(text, /console\.(log|info|debug|warn|error)/, `${path}: вывод в консоль`);
    assert.doesNotMatch(text, /https?:\/\//, `${path}: внешний адрес`);
  }
  const read = (name) => readFileSync(join(theme, 'src/login', name), 'utf8');
  // Новый пароль: поле password-new — PasswordField с isNew; у его input minLength 12 именно при isNew.
  const newPassword = jsxElements(read('pages-forms.tsx'), 'PasswordField').filter((el) => el.includes('name="password-new"'));
  assert.equal(newPassword.length, 1, 'одно поле password-new');
  assert.match(newPassword[0], /\bisNew\b/, 'password-new без isNew (minLength 12, new-password)');
  const confirm = jsxElements(read('pages-forms.tsx'), 'PasswordField').filter((el) => el.includes('name="password-confirm"'));
  assert.equal(confirm.length, 1, 'одно поле password-confirm');
  const password = read('password.tsx');
  const inputs = jsxElements(password, 'input');
  assert.equal(inputs.length, 1, 'в PasswordField один input');
  assert.match(inputs[0], /name=\{name\}/);
  assert.match(inputs[0], /minLength=\{isNew \? 12 : undefined\}/, 'input пароля: minLength 12 при isNew');
  assert.match(inputs[0], /autoComplete=\{isNew \? "new-password" : "current-password"\}/);
  assert.match(password, /setCustomValidity/, 'проверка совпадения паролей');
  assert.match(read('KcPage.tsx'), /default:\s*\n\s*\/\/ Unconfigured identity methods never expose a vendor\/default page\.\s*\n\s*return <UnavailablePage/, 'запасная ветка default');
});

test('экраны темы не используют relative-импорты за пределы пакета', () => {
  for (const { path, text } of sources()) {
    for (const m of text.matchAll(/from\s+["'](\.\.?\/[^"']+)["']/g)) {
      const target = join(theme, 'src', dirname(path), m[1]);
      assert.ok(!relative(theme, target).startsWith('..'), `${path}: импорт вне пакета ${m[1]}`);
    }
  }
});
