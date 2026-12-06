import { catalogPublicPageSchema, type CatalogFilter } from '@imbc/contracts';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Сводка продукции в строке публичной выдачи (OPR-06) — необязательное поле: одна неполная карточка проекции не должна
// ронять 500-м весь поиск каталога (m6). Без базы: снимок политики и признак v2 подменены, транзакция отдаёт строки.
vi.mock('../src/modules/catalog/catalog-reader.js', () => ({
  catalogSnapshot: (_db: unknown, _audit: unknown, _actor: unknown, _action: unknown, _route: unknown,
    run: (tx: unknown, auth: unknown) => Promise<unknown>) => run(currentTx, { scope: 'visible', policy: { can: () => null } }),
}));
vi.mock('../src/modules/catalog/catalog-company-projector.js', () => ({
  catalogV2Available: async () => true,
  // Delta v1.4: the stub page has no projection column; the search reads no form.
  catalogLegalFormAvailable: async () => false,
  readCatalogSection: vi.fn(),
  readCatalogVerifiedSections: vi.fn(),
}));

const { CatalogService } = await import('../src/modules/catalog/catalog.service.js');

let currentTx: unknown;
/** Транзакция с цепочкой drizzle: первый `select` — счётчик, второй — строки страницы. */
function fakeTx(rows: Record<string, unknown>[]) {
  let calls = 0;
  return {
    // A-01: a database without the Tier 3 membership (NFR-06, previous release) — no line is hidden.
    execute: async () => ({ rows: [{ available: false }] }),
    select: () => {
      calls += 1;
      const result = calls === 1 ? [{ total: rows.length }] : rows;
      const chain: Record<string, unknown> = {};
      for (const step of ['from', 'where', 'orderBy', 'limit']) chain[step] = () => chain;
      chain.offset = () => Promise.resolve(result);
      chain.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
        Promise.resolve(result).then(resolve, reject);
      return chain;
    },
  };
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n: number, productSummary: unknown) => ({
  profileId: uuid(n),
  bin: `90000000000${n}`,
  nameEn: `Synthetic ${n}`,
  nameRu: `Синтетик ${n}`,
  region: 'KZ-ATY',
  regions: ['KZ-ATY'],
  productSummary,
  commodityGroups: ['A'],
  mainTnved: null,
  certificateTypes: [],
  siteSurveyed: false,
  tier: 'tier_1',
  verifiedAt: new Date('2026-11-11T20:00:00Z'),
  updateStatus: 'active',
  pendingChanges: false,
  worksWithCount: 0,
});
const GOOD = {
  count: 2,
  first: { nameRu: 'Задвижка', nameEn: 'Valve', commodityType: { code: 'valves', names: { kk: null, ru: 'Задвижки', en: 'Valves' } } },
};
const FILTER = { sort: 'name', page: 1, pageSize: 20 } as CatalogFilter;
const ACTOR = { id: uuid(1), organizationId: uuid(2), role: 'operator' } as never;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('сводка продукции в выдаче каталога (OPR-06, m6)', () => {
  it('неполная сводка опускается у своей строки, страница отдаётся; одно предупреждение — только id профиля', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    // Карточка без `names` и с `code: null` у товарного вида — такую выдала бы неполная проекция.
    const broken = { count: 1, first: { nameRu: 'Секретное имя', nameEn: null, commodityType: { code: null } } };
    currentTx = fakeTx([row(1, GOOD), row(2, broken), row(3, { count: 0, first: null })]);
    const service = new CatalogService(null as never, null as never);

    const page = await service.search(FILTER, 'visible', ACTOR);

    expect(catalogPublicPageSchema.safeParse(page).success).toBe(true);
    const items = (page as { items: Record<string, unknown>[] }).items;
    expect(items.map((item) => item.profileId)).toEqual([uuid(1), uuid(2), uuid(3)]);
    expect(items[0]!.productSummary).toEqual(GOOD);
    expect('productSummary' in items[1]!).toBe(false);
    expect(items[2]!.productSummary).toEqual({ count: 0, first: null });
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0]![0]);
    expect(message).toContain(uuid(2));
    // Ни содержимого карточки, ни названий компании в журнале.
    expect(message).not.toContain('Секретное имя');
    expect(message).not.toContain('Synthetic');
    expect(message).not.toContain('Синтетик');
  });

  it('все сводки верны — предупреждений нет', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    currentTx = fakeTx([row(1, GOOD)]);
    const page = await new CatalogService(null as never, null as never).search(FILTER, 'visible', ACTOR);
    expect((page as { items: Record<string, unknown>[] }).items[0]!.productSummary).toEqual(GOOD);
    expect(warn).not.toHaveBeenCalled();
  });
});
