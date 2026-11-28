import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

// Снимок документов утверждённого дизайна портала от 28.11.2026.
// Публичный репозиторий: в документах не должно быть контактов (спека дизайна, 5.4).
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'docs/analyst/2026-11-28');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sourcePath = join(dir, 'SOURCE.json');

test('SOURCE.json: каждый файл снимка существует и совпадает по SHA-256', () => {
  assert.ok(existsSync(sourcePath), 'нет docs/analyst/2026-11-28/SOURCE.json');
  const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
  assert.equal(source.archive, 'imbc-portal-frontend.zip');
  assert.match(source.sha256, /^[0-9a-f]{64}$/);
  const names = Object.keys(source.files);
  assert.equal(names.length, 9);
  for (const name of names) {
    const path = join(dir, name);
    assert.ok(existsSync(path), `нет файла ${name}`);
    assert.equal(digest(readFileSync(path)), source.files[name], `хеш ${name} не совпадает`);
  }
});

test('в папке снимка нет адресов почты и телефонов', () => {
  assert.ok(existsSync(dir), 'нет папки docs/analyst/2026-11-28');
  for (const name of readdirSync(dir)) {
    const text = readFileSync(join(dir, name), 'utf8');
    assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, `адрес почты в ${name}`);
    assert.doesNotMatch(text, /\+7[\s\d()-]{9,}/, `телефон в ${name}`);
  }
});

test('design-reference не отслеживается Git', () => {
  const tracked = execFileSync('git', ['ls-files', 'design-reference'], { cwd: root, encoding: 'utf8' });
  assert.equal(tracked.trim(), '');
});
