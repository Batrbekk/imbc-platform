import { describe, expect, it } from 'vitest';
import {
  portalInquiryCreateSchema,
  portalInquiryAppendSchema,
  portalInquiryListQuerySchema,
  portalInquiryReadSchema,
  portalInquiryAttachmentSchema,
} from '../src/portal-inquiries.js';

const profileId = '08150763-a8b1-44ae-9d0a-820e3d546571';
describe('OPR-20/GEN-08: the mailbox contract separates audience, messages and personal reads', () => {
  it('keeps two selected counterparties and statuses on the wire; a UTC date interval may not run backwards', () => {
    expect(
      portalInquiryListQuerySchema.parse({ counterparty: ['manufacturer', 'imbc'], status: 'received_reply' }),
    ).toMatchObject({
      counterparty: ['manufacturer', 'imbc'],
      status: ['received_reply'],
      direction: 'all',
      offset: 0,
      limit: 10,
    });
    expect(portalInquiryListQuerySchema.safeParse({ from: '2026-12-01', to: '2026-11-01' }).success).toBe(false);
    expect(portalInquiryListQuerySchema.safeParse({ counterparty: 'any' }).success).toBe(false);
  });
  it('does not let the client choose who sent the message; anonymity is exclusive to direct manufacturer requests', () => {
    const base = {
      subject: 'Вопрос',
      body: 'Скажите, пожалуйста',
      counterparty: 'manufacturer',
      profileId,
      anonymous: true,
    };
    expect(portalInquiryCreateSchema.safeParse(base).success).toBe(true);
    expect(portalInquiryCreateSchema.safeParse({ ...base, counterparty: 'imbc' }).success).toBe(false);
    expect(portalInquiryCreateSchema.safeParse({ ...base, createdBy: profileId }).success).toBe(false);
    expect(portalInquiryCreateSchema.safeParse({ ...base, profileId: undefined }).success).toBe(false);
  });
  it('binds a read to the version displayed and a message to distinct uploaded files', () => {
    expect(portalInquiryReadSchema.safeParse({ isRead: true, version: 0 }).success).toBe(false);
    expect(portalInquiryReadSchema.parse({ isRead: false, version: 1 })).toEqual({ isRead: false, version: 1 });
    expect(portalInquiryAppendSchema.safeParse({ body: '   ' }).success).toBe(false);
    expect(portalInquiryAppendSchema.safeParse({ body: 'данные', attachmentIds: [profileId, profileId] }).success).toBe(
      false,
    );
    expect(
      portalInquiryAttachmentSchema.safeParse({
        id: profileId,
        name: 'x.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 42,
        storageKey: 'private',
      }).success,
    ).toBe(false);
  });
});
