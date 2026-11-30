import { describe, expect, it } from 'vitest';
import { reviewFieldTargets, reviewFieldRemarksSchema } from '../src/review-field-remarks.js';
import { reviewSectionDecisionInputSchema } from '../src/review.js';

const first = '00000000-0000-4000-8000-000000000001',
  second = '00000000-0000-4000-8000-000000000002';
describe('submitted review field paths', () => {
  it('pins product feedback to business identity while remapping the editable row', () => {
    const one = { identityId: first, nameRu: 'A', internalSetting: true },
      two = { identityId: second, nameRu: 'B' };
    const reordered = reviewFieldTargets('products', { products: [two, one, { identityId: null, nameRu: 'new' }] });
    expect(reordered.filter((t) => t.label === 'profileProducts.nameRu').map((t) => [t.path, t.formPath])).toEqual([
      ['products.' + second + '.nameRu', 'products.0.nameRu'],
      ['products.' + first + '.nameRu', 'products.1.nameRu'],
    ]);
    expect(reordered.some((t) => t.path.includes('internalSetting') || t.path.startsWith('products.2.'))).toBe(false);
    expect(
      reviewFieldTargets('contacts', { contacts: [{ email: 'one@fixture.local' }, null] }).map((t) => t.path),
    ).toEqual(['contacts.0.email']);
  });
  it('rejects duplicate/invalid paths, extraneous properties, excessive text and verified outcomes with unresolved notes', () => {
    const note = { path: 'contacts.0.email', text: ' fix ' };
    expect(reviewFieldRemarksSchema.parse([note])).toEqual([{ ...note, text: 'fix' }]);
    for (const input of [
      [note, note],
      [{ ...note, path: '__proto__.email' }],
      [{ ...note, path: 'contacts.01.email' }],
      [{ ...note, text: 'x'.repeat(2001) }],
      [{ ...note, text: '  ' }],
      [{ ...note, tenant: first }],
    ])
      expect(reviewFieldRemarksSchema.safeParse(input).success).toBe(false);
    const batch = {
      sectionRevisionId: first,
      expectedDecisionId: null,
      outcome: 'rejected',
      comment: null,
      items: [],
      fieldRemarks: [note],
    };
    expect(reviewSectionDecisionInputSchema.safeParse(batch).success).toBe(true);
    expect(reviewSectionDecisionInputSchema.safeParse({ ...batch, outcome: 'verified' }).success).toBe(false);
    expect(
      reviewSectionDecisionInputSchema.safeParse({
        ...batch,
        items: [{ subject: { kind: 'document', documentId: second }, outcome: 'rejected' }],
      }).success,
    ).toBe(false);
  });
});
