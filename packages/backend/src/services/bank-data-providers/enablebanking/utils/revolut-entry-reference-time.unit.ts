import { describe, expect, it } from '@jest/globals';

import { getRevolutEntryReferenceTime, resolveInferredEntryReferenceTime } from './revolut-entry-reference-time';

describe('getRevolutEntryReferenceTime', () => {
  it('decodes Revolut timestamp-prefixed entry references to exact UTC instants', () => {
    expect(getRevolutEntryReferenceTime({ entryReference: '6b3577f4-9d64-a453-8251-bebff205c835' })?.toISOString()).toBe(
      '2026-12-30T21:30:28.000Z',
    );
    expect(getRevolutEntryReferenceTime({ entryReference: '6b357942-80e7-abab-873e-62a8ac6084b3' })?.toISOString()).toBe(
      '2026-12-30T21:36:02.000Z',
    );
    expect(getRevolutEntryReferenceTime({ entryReference: '681a1871-02c4-ab88-921a-727fc5085c8f' })?.toISOString()).toBe(
      '2025-05-06T14:10:57.000Z',
    );
  });

  it('rejects standard UUIDv4 and non-matching strings', () => {
    expect(getRevolutEntryReferenceTime({ entryReference: '6b3577f4-9d64-4453-8251-bebff205c835' })).toBeNull();
    expect(getRevolutEntryReferenceTime({ entryReference: '202612181002003556' })).toBeNull();
    expect(getRevolutEntryReferenceTime({ entryReference: undefined })).toBeNull();
  });

  it('rejects out-of-range timestamps', () => {
    expect(getRevolutEntryReferenceTime({ entryReference: '00000001-0000-a000-8000-000000000000' })).toBeNull();
    expect(getRevolutEntryReferenceTime({ entryReference: 'ffffffff-0000-a000-8000-000000000000' })).toBeNull();
  });
});

describe('resolveInferredEntryReferenceTime', () => {
  it('resolves Revolut timestamps when the UTC calendar day matches booking_date', () => {
    const result = resolveInferredEntryReferenceTime({
      entryReference: '6b3577f4-9d64-a453-8251-bebff205c835',
      rawTransaction: { booking_date: '2026-12-30' },
      isOtpHungary: false,
      isRevolut: true,
    });

    expect(result?.toISOString()).toBe('2026-12-30T21:30:28.000Z');
  });

  it('keeps late-UTC purchases anchored to Revolut UTC booking_date even when local Budapest day is +1', () => {
    // 2025-04-28T22:57:09Z is 2025-04-29T00:57:09 in Europe/Budapest, while Revolut sets booking_date = 2025-04-28.
    const result = resolveInferredEntryReferenceTime({
      entryReference: '681007c5-0000-a000-8000-000000000000',
      rawTransaction: { booking_date: '2025-04-28' },
      isOtpHungary: false,
      isRevolut: true,
    });

    expect(result?.toISOString()).toBe('2025-04-28T22:57:09.000Z');
  });

  it('rejects Revolut timestamps when booking_date disagrees', () => {
    const result = resolveInferredEntryReferenceTime({
      entryReference: '6b3577f4-9d64-a453-8251-bebff205c835',
      rawTransaction: { booking_date: '2026-12-31' },
      isOtpHungary: false,
      isRevolut: true,
    });

    expect(result).toBeNull();
  });

  it('ignores non-matching banks', () => {
    expect(
      resolveInferredEntryReferenceTime({
        entryReference: '6b3577f4-9d64-a453-8251-bebff205c835',
        rawTransaction: { booking_date: '2026-12-30' },
        isOtpHungary: false,
        isRevolut: false,
      }),
    ).toBeNull();
  });
});
