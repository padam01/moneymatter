import type { RecordId } from '@bt/shared/types';
import { describe, expect, it } from '@jest/globals';
import { buildReceiptItemsSystemPrompt } from '@services/document-extraction/extract-receipt-items.service';
import { normalizeQuantityAndUnit } from '@services/receipt-items/normalize-units';
import {
  type AnalyticsNormalizedEntry,
  computeCategoryBreakdown,
  computePersonalInflation,
  computeStoreBasketComparison,
  computeStoreComparison,
  computeTagBreakdown,
} from '@services/receipt-items/receipt-analytics.service';
import { computeReceiptTransactionSyncPlan } from '@services/receipt-items/sync-transaction-from-items.service';

const asRecordId = ({ value }: { value: string }): RecordId => value as RecordId;

describe('Receipt items unit helpers', () => {
  describe('normalizeQuantityAndUnit', () => {
    it('normalizes metric mass and volume including package size multiplication', () => {
      expect(normalizeQuantityAndUnit({ quantity: 2, unit: 'db', packageSize: 500, packageUnit: 'g' })).toEqual({
        normalizedQuantity: 1,
        normalizedUnit: 'kg',
      });
      expect(normalizeQuantityAndUnit({ quantity: 3, unit: 'pcs', packageSize: 500, packageUnit: 'ml' })).toEqual({
        normalizedQuantity: 1.5,
        normalizedUnit: 'l',
      });
      expect(normalizeQuantityAndUnit({ quantity: 25, unit: 'dkg' })).toEqual({
        normalizedQuantity: 0.25,
        normalizedUnit: 'kg',
      });
    });

    it('normalizes imperial mass and volume units', () => {
      const lbResult = normalizeQuantityAndUnit({ quantity: 2, unit: 'lb' });
      expect(lbResult.normalizedUnit).toBe('kg');
      expect(lbResult.normalizedQuantity).toBeCloseTo(0.907185, 5);

      const ozPkgResult = normalizeQuantityAndUnit({ quantity: 1, unit: 'can', packageSize: 12, packageUnit: 'fl oz' });
      expect(ozPkgResult.normalizedUnit).toBe('l');
      expect(ozPkgResult.normalizedQuantity).toBeCloseTo(0.354882, 5);

      const galResult = normalizeQuantityAndUnit({ quantity: 1, unit: 'gal' });
      expect(galResult.normalizedUnit).toBe('l');
      expect(galResult.normalizedQuantity).toBeCloseTo(3.785412, 5);
    });
  });

  describe('buildReceiptItemsSystemPrompt', () => {
    it('instructs reusing Known products before inventing duplicates and respects language directive', () => {
      const autoPrompt = buildReceiptItemsSystemPrompt({ productNameLanguage: 'auto' });
      expect(autoPrompt).toContain('ALWAYS inspect the Known products list before creating a new productName');
      expect(autoPrompt).toContain('same language as the receipt');

      const huPrompt = buildReceiptItemsSystemPrompt({ productNameLanguage: 'hu' });
      expect(huPrompt).toContain('always write them in Hungarian');

      const enPrompt = buildReceiptItemsSystemPrompt({ productNameLanguage: 'en' });
      expect(enPrompt).toContain('always write them in English');

      const dePrompt = buildReceiptItemsSystemPrompt({ productNameLanguage: 'de' });
      expect(dePrompt).toContain('always write them in German');

      const ukPrompt = buildReceiptItemsSystemPrompt({ productNameLanguage: 'uk' });
      expect(ukPrompt).toContain('always write them in Ukrainian');
      expect(ukPrompt).toContain('Known categories');
      expect(ukPrompt).toContain('originalUnitPrice and originalTotalPrice');
      expect(ukPrompt).toContain('discountAmount');
    });
  });

  describe('computeStoreComparison', () => {
    it('ranks stores by latest unit price ascending and computes % diff from cheapest', () => {
      const sparId = asRecordId({ value: '11111111-1111-4111-8111-111111111111' });
      const aldiId = asRecordId({ value: '22222222-2222-4222-8222-222222222222' });
      const milkId = asRecordId({ value: '33333333-3333-4333-8333-333333333333' });

      const entries: AnalyticsNormalizedEntry[] = [
        {
          dateStr: '2026-10-01',
          payeeId: sparId,
          storeName: 'Spar',
          productId: milkId,
          productName: 'Milk',
          productDefaultUnit: 'l',
          categoryId: null,
          categoryName: null,
          categoryColor: null,
          baseTotalSpent: 1000,
          effectiveQuantity: 2,
          effectiveUnitPrice: 500,
        },
        {
          dateStr: '2026-10-10',
          payeeId: sparId,
          storeName: 'Spar',
          productId: milkId,
          productName: 'Milk',
          productDefaultUnit: 'l',
          categoryId: null,
          categoryName: null,
          categoryColor: null,
          baseTotalSpent: 600,
          effectiveQuantity: 1,
          effectiveUnitPrice: 600,
        },
        {
          dateStr: '2026-10-12',
          payeeId: aldiId,
          storeName: 'Aldi',
          productId: milkId,
          productName: 'Milk',
          productDefaultUnit: 'l',
          categoryId: null,
          categoryName: null,
          categoryColor: null,
          baseTotalSpent: 480,
          effectiveQuantity: 1,
          effectiveUnitPrice: 480,
        },
      ];

      const comparison = computeStoreComparison({ entries });
      expect(comparison).toHaveLength(2);
      expect(comparison[0]).toMatchObject({
        payeeId: aldiId,
        storeName: 'Aldi',
        latestUnitPrice: 480,
        avgUnitPrice: 480,
        minUnitPrice: 480,
        purchaseCount: 1,
        diffFromCheapestPercent: 0,
      });
      expect(comparison[1]).toMatchObject({
        payeeId: sparId,
        storeName: 'Spar',
        latestUnitPrice: 600,
        avgUnitPrice: 533.33,
        minUnitPrice: 500,
        purchaseCount: 2,
        diffFromCheapestPercent: 25,
      });
    });
  });

  describe('computeStoreBasketComparison', () => {
    const sparId = asRecordId({ value: '11111111-1111-4111-8111-111111111111' });
    const aldiId = asRecordId({ value: '22222222-2222-4222-8222-222222222222' });
    const lidlId = asRecordId({ value: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
    const p1 = asRecordId({ value: '33333333-3333-4333-8333-333333333333' });
    const p2 = asRecordId({ value: '44444444-4444-4444-8444-444444444444' });
    const p3 = asRecordId({ value: '55555555-5555-4555-8555-555555555555' });
    const pExcluded = asRecordId({ value: '66666666-6666-4666-8666-666666666666' });

    const makeEntry = ({
      payeeId,
      storeName,
      productId,
      productName,
      price,
      excludeFromPriceAnalytics,
    }: {
      payeeId: RecordId;
      storeName: string;
      productId: RecordId;
      productName: string;
      price: number;
      excludeFromPriceAnalytics?: boolean;
    }): AnalyticsNormalizedEntry => ({
      dateStr: '2026-10-01',
      payeeId,
      storeName,
      productId,
      productName,
      productDefaultUnit: 'pcs',
      excludeFromPriceAnalytics,
      categoryId: null,
      categoryName: null,
      categoryColor: null,
      baseTotalSpent: price,
      effectiveQuantity: 1,
      effectiveUnitPrice: price,
    });

    it('excludes entries marked with excludeFromPriceAnalytics from basket and shared products', () => {
      const entries: AnalyticsNormalizedEntry[] = [
        makeEntry({ payeeId: aldiId, storeName: 'Aldi', productId: p1, productName: 'Milk', price: 400 }),
        makeEntry({ payeeId: sparId, storeName: 'Spar', productId: p1, productName: 'Milk', price: 500 }),
        makeEntry({
          payeeId: aldiId,
          storeName: 'Aldi',
          productId: pExcluded,
          productName: 'Deposit Bottle',
          price: 1000,
          excludeFromPriceAnalytics: true,
        }),
        makeEntry({
          payeeId: sparId,
          storeName: 'Spar',
          productId: pExcluded,
          productName: 'Deposit Bottle',
          price: 50,
          excludeFromPriceAnalytics: true,
        }),
      ];

      const { storeBasketComparison, sharedProducts } = computeStoreBasketComparison({ entries });
      expect(sharedProducts).toHaveLength(1);
      expect(sharedProducts[0]?.productId).toBe(p1);
      expect(storeBasketComparison).toHaveLength(2);
      expect(storeBasketComparison[0]?.storeName).toBe('Aldi');
      expect(storeBasketComparison[0]?.sharedProductCount).toBe(1);
      expect(storeBasketComparison[0]?.avgDiffVsCheapestPercent).toBe(0);
      expect(storeBasketComparison[1]?.storeName).toBe('Spar');
      expect(storeBasketComparison[1]?.avgDiffVsCheapestPercent).toBe(25);
    });

    it('prioritizes stores meeting minSharedForRanking (3) over 1-item cheaper outliers', () => {
      const entries: AnalyticsNormalizedEntry[] = [
        // 3 shared products between Aldi and Spar; Aldi is cheaper on 2, Spar on 1
        makeEntry({ payeeId: aldiId, storeName: 'Aldi', productId: p1, productName: 'Milk', price: 400 }),
        makeEntry({ payeeId: sparId, storeName: 'Spar', productId: p1, productName: 'Milk', price: 500 }),
        makeEntry({ payeeId: aldiId, storeName: 'Aldi', productId: p2, productName: 'Bread', price: 500 }),
        makeEntry({ payeeId: sparId, storeName: 'Spar', productId: p2, productName: 'Bread', price: 600 }),
        makeEntry({ payeeId: aldiId, storeName: 'Aldi', productId: p3, productName: 'Eggs', price: 900 }),
        makeEntry({ payeeId: sparId, storeName: 'Spar', productId: p3, productName: 'Eggs', price: 1000 }),
        // Lidl only shares 1 product (Eggs) and is the cheapest on that single item
        makeEntry({ payeeId: lidlId, storeName: 'Lidl', productId: p3, productName: 'Eggs', price: 700 }),
      ];

      const { storeBasketComparison } = computeStoreBasketComparison({ entries });
      expect(storeBasketComparison.map((r) => r.storeName)).toEqual(['Aldi', 'Spar', 'Lidl']);
      expect(storeBasketComparison[2]).toMatchObject({
        storeName: 'Lidl',
        sharedProductCount: 1,
        avgDiffVsCheapestPercent: 0,
      });
    });

    it('falls back to maxSharedCount when no store reaches 3 shared products', () => {
      const entries: AnalyticsNormalizedEntry[] = [
        makeEntry({ payeeId: aldiId, storeName: 'Aldi', productId: p1, productName: 'Milk', price: 400 }),
        makeEntry({ payeeId: sparId, storeName: 'Spar', productId: p1, productName: 'Milk', price: 500 }),
        makeEntry({ payeeId: aldiId, storeName: 'Aldi', productId: p2, productName: 'Bread', price: 500 }),
        makeEntry({ payeeId: sparId, storeName: 'Spar', productId: p2, productName: 'Bread', price: 600 }),
        // Lidl only shares 1 product and is cheapest on it, so it ranks behind the 2-product stores
        makeEntry({ payeeId: lidlId, storeName: 'Lidl', productId: p2, productName: 'Bread', price: 350 }),
      ];

      const { storeBasketComparison } = computeStoreBasketComparison({ entries });
      expect(storeBasketComparison.map((r) => r.storeName)).toEqual(['Aldi', 'Spar', 'Lidl']);
    });
  });

  describe('computeCategoryBreakdown', () => {
    it('aggregates spend and share percentages including uncategorized items', () => {
      const catDrinks = asRecordId({ value: '44444444-4444-4444-8444-444444444444' });
      const entries: AnalyticsNormalizedEntry[] = [
        {
          dateStr: '2026-10-01',
          payeeId: null,
          storeName: null,
          productId: null,
          productName: null,
          productDefaultUnit: null,
          categoryId: catDrinks,
          categoryName: 'Drinks',
          categoryColor: '#22c55e',
          baseTotalSpent: 1500,
          effectiveQuantity: 2,
          effectiveUnitPrice: 750,
        },
        {
          dateStr: '2026-10-02',
          payeeId: null,
          storeName: null,
          productId: null,
          productName: null,
          productDefaultUnit: null,
          categoryId: null,
          categoryName: null,
          categoryColor: null,
          baseTotalSpent: 500,
          effectiveQuantity: 1,
          effectiveUnitPrice: 500,
        },
      ];

      const breakdown = computeCategoryBreakdown({ entries, grandTotalSpent: 2000 });
      expect(breakdown).toEqual([
        {
          categoryId: catDrinks,
          categoryName: 'Drinks',
          categoryColor: '#22c55e',
          totalSpent: 1500,
          itemCount: 1,
          sharePercent: 75,
        },
        {
          categoryId: null,
          categoryName: null,
          categoryColor: null,
          totalSpent: 500,
          itemCount: 1,
          sharePercent: 25,
        },
      ]);
    });
  });

  describe('computePersonalInflation', () => {
    it('computes spend-weighted basket inflation across products bought on 2+ distinct dates', () => {
      const coffeeId = asRecordId({ value: '55555555-5555-4555-8555-555555555555' });
      const breadId = asRecordId({ value: '66666666-6666-4666-8666-666666666666' });
      const oneOffId = asRecordId({ value: '77777777-7777-4777-8777-777777777777' });

      const entries: AnalyticsNormalizedEntry[] = [
        // Coffee: +20% (1000 -> 1200), totalSpent = 2200
        {
          dateStr: '2026-09-01',
          payeeId: null,
          storeName: null,
          productId: coffeeId,
          productName: 'Coffee',
          productDefaultUnit: 'kg',
          categoryId: null,
          categoryName: null,
          categoryColor: null,
          baseTotalSpent: 1000,
          effectiveQuantity: 1,
          effectiveUnitPrice: 1000,
        },
        {
          dateStr: '2026-10-01',
          payeeId: null,
          storeName: null,
          productId: coffeeId,
          productName: 'Coffee',
          productDefaultUnit: 'kg',
          categoryId: null,
          categoryName: null,
          categoryColor: null,
          baseTotalSpent: 1200,
          effectiveQuantity: 1,
          effectiveUnitPrice: 1200,
        },
        // Bread: -10% (500 -> 450), totalSpent = 950
        {
          dateStr: '2026-09-05',
          payeeId: null,
          storeName: null,
          productId: breadId,
          productName: 'Bread',
          productDefaultUnit: 'pcs',
          categoryId: null,
          categoryName: null,
          categoryColor: null,
          baseTotalSpent: 500,
          effectiveQuantity: 1,
          effectiveUnitPrice: 500,
        },
        {
          dateStr: '2026-10-05',
          payeeId: null,
          storeName: null,
          productId: breadId,
          productName: 'Bread',
          productDefaultUnit: 'pcs',
          categoryId: null,
          categoryName: null,
          categoryColor: null,
          baseTotalSpent: 450,
          effectiveQuantity: 1,
          effectiveUnitPrice: 450,
        },
        // Single-purchase item: excluded
        {
          dateStr: '2026-10-10',
          payeeId: null,
          storeName: null,
          productId: oneOffId,
          productName: 'Toaster',
          productDefaultUnit: 'pcs',
          categoryId: null,
          categoryName: null,
          categoryColor: null,
          baseTotalSpent: 8000,
          effectiveQuantity: 1,
          effectiveUnitPrice: 8000,
        },
      ];

      const inflation = computePersonalInflation({ entries });
      expect(inflation).not.toBeNull();
      expect(inflation!.trackedProductCount).toBe(2);
      expect(inflation!.increasedCount).toBe(1);
      expect(inflation!.decreasedCount).toBe(1);
      expect(inflation!.unchangedCount).toBe(0);
      // (2200 * 20 + 950 * -10) / (2200 + 950) = 34500 / 3150 = 10.95 -> 11.0%
      expect(inflation!.basketChangePercent).toBe(11);
      expect(inflation!.items[0]?.productName).toBe('Coffee');
      expect(inflation!.items[1]?.productName).toBe('Bread');
    });

    it('returns null when no product has 2+ distinct dates', () => {
      const inflation = computePersonalInflation({
        entries: [
          {
            dateStr: '2026-10-01',
            payeeId: null,
            storeName: null,
            productId: asRecordId({ value: '11111111-1111-4111-8111-111111111111' }),
            productName: 'OnlyOnce',
            productDefaultUnit: 'pcs',
            categoryId: null,
            categoryName: null,
            categoryColor: null,
            baseTotalSpent: 100,
            effectiveQuantity: 1,
            effectiveUnitPrice: 100,
          },
        ],
      });
      expect(inflation).toBeNull();
    });
  });

  describe('computeTagBreakdown', () => {
    it('aggregates spend across multi-tag items and includes untagged bucket', () => {
      const mustTag = asRecordId({ value: '88888888-8888-4888-8888-888888888888' });
      const bioTag = asRecordId({ value: '99999999-9999-4999-8999-999999999999' });

      const entries: AnalyticsNormalizedEntry[] = [
        {
          dateStr: '2026-10-01',
          payeeId: null,
          storeName: null,
          productId: null,
          productName: 'Chicken',
          productDefaultUnit: 'kg',
          categoryId: null,
          categoryName: null,
          categoryColor: null,
          tags: [
            { id: mustTag, name: 'Must', color: '#ef4444' },
            { id: bioTag, name: 'Bio', color: '#22c55e' },
          ],
          baseTotalSpent: 1500,
          effectiveQuantity: 1,
          effectiveUnitPrice: 1500,
        },
        {
          dateStr: '2026-10-02',
          payeeId: null,
          storeName: null,
          productId: null,
          productName: 'Soda',
          productDefaultUnit: 'l',
          categoryId: null,
          categoryName: null,
          categoryColor: null,
          tags: [],
          baseTotalSpent: 500,
          effectiveQuantity: 1,
          effectiveUnitPrice: 500,
        },
      ];

      const breakdown = computeTagBreakdown({ entries, grandTotalSpent: 2000 });
      expect(breakdown).toEqual([
        {
          tagId: mustTag,
          tagName: 'Must',
          tagColor: '#ef4444',
          totalSpent: 1500,
          itemCount: 1,
          sharePercent: 75,
        },
        {
          tagId: bioTag,
          tagName: 'Bio',
          tagColor: '#22c55e',
          totalSpent: 1500,
          itemCount: 1,
          sharePercent: 75,
        },
        {
          tagId: null,
          tagName: null,
          tagColor: null,
          totalSpent: 500,
          itemCount: 1,
          sharePercent: 25,
        },
      ]);
    });
  });

  describe('computeReceiptTransactionSyncPlan', () => {
    const foodCat = asRecordId({ value: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
    const diyCat = asRecordId({ value: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
    const mustTag = asRecordId({ value: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' });
    const hobbyTag = asRecordId({ value: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' });

    it('assigns single primary category with no splits when all categorized items share one category', () => {
      const plan = computeReceiptTransactionSyncPlan({
        items: [
          {
            totalPrice: 1000,
            productName: 'Chicken',
            rawName: 'CSIRKEMELL',
            categoryId: foodCat,
            tagIds: [mustTag],
          },
          {
            totalPrice: 500,
            productName: 'Bread',
            rawName: 'KENYÉR',
            categoryId: foodCat,
            tagIds: [],
          },
        ],
        transactionAmount: 1500,
        minSplitAmount: 1,
        tagSyncMode: 'dominant',
      });

      expect(plan).toEqual({
        primaryCategoryId: foodCat,
        splits: [],
        appliedTagIds: [mustTag],
      });
    });

    it('creates splits for secondary categories, scales when items exceed tx amount, and respects dominant vs all tags', () => {
      const items = [
        {
          totalPrice: 8000,
          productName: 'Cordless Drill',
          rawName: 'PARKSIDE FÚRÓ',
          categoryId: diyCat,
          tagIds: [hobbyTag],
        },
        {
          totalPrice: 4000,
          productName: 'Chicken',
          rawName: 'CSIRKEMELL',
          categoryId: foodCat,
          tagIds: [mustTag],
        },
      ];

      // Items sum = 12000, transactionAmount = 9000 -> scale = 0.75 -> secondary foodCat = 3000
      const dominantPlan = computeReceiptTransactionSyncPlan({
        items,
        transactionAmount: 9000,
        minSplitAmount: 1,
        tagSyncMode: 'dominant',
      });

      expect(dominantPlan).toEqual({
        primaryCategoryId: diyCat,
        splits: [
          {
            categoryId: foodCat,
            amount: 3000,
            note: 'Chicken',
          },
        ],
        appliedTagIds: [hobbyTag],
      });

      const allTagsPlan = computeReceiptTransactionSyncPlan({
        items,
        transactionAmount: 9000,
        minSplitAmount: 1,
        tagSyncMode: 'all',
      });

      expect(allTagsPlan.appliedTagIds).toEqual([hobbyTag, mustTag]);
    });
  });
});
