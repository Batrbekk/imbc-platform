import { catalogFilterSchema } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { CatalogService, catalogOrder } from '../src/modules/catalog/catalog.service.js';

const orderText = (sort: Parameters<typeof catalogOrder>[0]) =>
  new PgDialect().sqlToQuery(sql.join(catalogOrder(sort), sql`, `)).sql;

describe('порядок выдачи каталога (UPD-04, OPR-01, OPR-33)', () => {
  it.each(['name', 'verified_at', 'region'] as const)(
    'сортировка %s сначала опускает unresponsive (UPD-04)',
    (sort) => {
      expect(orderText(sort)).toMatch(/^\(?"catalog_visible"\."update_status" = 'unresponsive'\)? asc/);
    },
  );

  it.each([
    ['name', '"catalog_visible"."name_ru" asc'],
    ['verified_at', '"catalog_visible"."verified_at" desc'],
    ['region', '"catalog_visible"."region" asc, "catalog_visible"."name_ru" asc'],
  ] as const)('после статуса — прежние ключи сортировки %s, без ключа между active и outdated', (sort, rest) => {
    expect(orderText(sort)).toBe(
      `("catalog_visible"."update_status" = 'unresponsive') asc, ${rest}, "catalog_visible"."profile_id" asc`,
    );
  });

  it.each(['name', 'verified_at', 'region'] as const)(
    'сортировка %s заканчивается уникальным profile_id: страницы устойчивы при равных ключах (OPR-01)',
    (sort) => {
      expect(orderText(sort)).toMatch(/, "catalog_visible"\."profile_id" asc$/);
    },
  );
});

describe('условия фильтров каталога (OPR-02, OPR-04)', () => {
  const service = new CatalogService(null as never, null as never);
  const conditions = (query: Record<string, string>, mode: 'public' | 'legacy' = 'public') =>
    service.buildConditions(catalogFilterSchema.parse(query), mode).map((c) => new PgDialect().sqlToQuery(c));

  it('условие по тиру появляется только при заданном фильтре (OPR-02)', () => {
    expect(conditions({})).toEqual([]);
    expect(conditions({ tier: '' })).toEqual([]);

    const [tier, ...rest] = conditions({ tier: 'tier_2' });
    expect(rest).toEqual([]);
    // Решение владельца 30.11.2026: уровень — выбор эксперта, при отсутствии выбора учитывается обследование; не сгенерированная колонка.
    expect(tier!.sql).toContain('profile_tier_selection');
    expect(tier!.sql).not.toContain('"catalog_visible"."tier"');
    expect(tier!.params).toEqual(['tier_2']);
  });

  it('несколько тиров — одно условие с OR внутри фильтра (OPR-04)', () => {
    const [tier, ...rest] = conditions({ tier: 'tier_1,tier_2' });
    expect(rest).toEqual([]);
    expect(tier!.sql).toMatch(/^coalesce\(\(select s\.tier from profile_tier_selection s where s\.profile_id="catalog_visible"\."profile_id"\),case when exists\s*\(/s);
    expect(tier!.sql).toContain("r.visit_started_on is not null");
    expect(tier!.sql).toMatch(/then 'tier_2'::profile_tier else 'tier_1'::profile_tier end\) in \(\$1, \$2\)$/);
    expect(tier!.params).toEqual(['tier_1', 'tier_2']);
  });

  it('the historical 0037 projection never reads later manual-tier tables and preserves multiple selections', () => {
    const [legacy, ...rest] = conditions({ tier: 'tier_1,tier_2' }, 'legacy');
    expect(rest).toEqual([]);
    expect(legacy!.sql).toBe('"catalog_visible"."tier"::text in ($1, $2)');
    expect(legacy!.params).toEqual(['tier_1', 'tier_2']);
  });

  it('«Tier 3» прототипа: уровень компании Tier 3 или продукция Tier 3 — одно условие с OR (tierMatches)', () => {
    const [either, ...rest] = conditions({ tier: 'tier_3', productTier3: 'true' });
    expect(rest).toEqual([]);
    expect(either!.sql).toMatch(/^\(.* in \(\$1\) or \(\s*catalog_projection_current_cached\("catalog_visible"\."profile_id"\) and exists/s);
    expect(either!.params).toEqual(['tier_3']);
    // Без tier_3 в списке фильтры по-прежнему через AND (OPR-04).
    expect(conditions({ tier: 'tier_2', productTier3: 'true' })).toHaveLength(2);
    expect(conditions({ productTier3: 'false' })).toHaveLength(1);
  });

  it('NFR-06: без миграции 0121 (подписки во время обновления) условия используют полную проверку проекции', () => {
    const query = catalogFilterSchema.parse({ tier: 'tier_3', productTier3: 'true', agarYear: '2026' });
    const render = (cache: boolean) => service.buildConditions(query, 'public', 'independent', null, true, cache)
      .map((c) => new PgDialect().sqlToQuery(c).sql).join(' ');
    expect(render(true)).toContain('catalog_projection_current_cached(');
    expect(render(false)).not.toContain('catalog_projection_current_cached(');
    expect(render(false).match(/catalog_projection_current\(/g)).toHaveLength(2);
  });
});
