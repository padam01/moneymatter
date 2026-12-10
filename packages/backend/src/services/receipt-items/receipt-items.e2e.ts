import { NONEXISTENT_ID } from '@common/lib/record-id-helpers';
import { describe, expect, it } from '@jest/globals';
import { ERROR_CODES } from '@js/errors';
import * as helpers from '@tests/helpers';

describe('Receipt Items API', () => {
  it('saves and lists receipt items, auto-creating products and learning aliases', async () => {
    const account = await helpers.createAccount({ raw: true });
    const store = await helpers.createPayee({ payload: { name: 'Spar' }, raw: true });
    const [tx] = await helpers.createTransaction({
      payload: helpers.buildTransactionPayload({
        accountId: account.id,
        payeeId: store.id,
        amount: 1200,
      }),
      raw: true,
    });

    const saved = await helpers.saveReceiptItems({
      transactionId: tx!.id,
      items: [
        {
          rawName: 'XIXO Ízesített víz 1,5L',
          newProductName: 'Flavored water',
          defaultUnit: 'l',
          brand: 'Xixo',
          quantity: 2,
          unit: 'db',
          normalizedQuantity: 3,
          unitPrice: 600,
          totalPrice: 1200,
          position: 0,
        },
      ],
      raw: true,
    });

    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      rawName: 'XIXO Ízesített víz 1,5L',
      productName: 'Flavored water',
      brand: 'Xixo',
      normalizedQuantity: 3,
      totalPrice: 1200,
    });

    const listed = await helpers.listReceiptItems({ transactionId: tx!.id, raw: true });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe(saved[0]?.id);

    const products = await helpers.listProducts({ raw: true });
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({ name: 'Flavored water', itemCount: 1, aliasCount: 1 });
  });

  it('updates, merges, and deletes empty product groups and aliases, and reassigns individual items', async () => {
    const account = await helpers.createAccount({ raw: true });
    const store = await helpers.createPayee({ payload: { name: 'Lidl' }, raw: true });
    const category = await helpers.addCustomCategory({ name: 'Beverages', color: '#22c55e', raw: true });
    const [tx] = await helpers.createTransaction({
      payload: helpers.buildTransactionPayload({ accountId: account.id, payeeId: store.id, amount: 900 }),
      raw: true,
    });

    await helpers.saveReceiptItems({
      transactionId: tx!.id,
      items: [
        {
          rawName: 'APENTA 1.5L',
          newProductName: 'Flavored water',
          defaultUnit: 'l',
          brand: 'Apenta',
          quantity: 1,
          unit: 'db',
          normalizedQuantity: 1.5,
          unitPrice: 450,
          totalPrice: 450,
          position: 0,
        },
        {
          rawName: 'XIXO TEA WATER 1.5L',
          newProductName: 'Xixo flavored water',
          defaultUnit: 'l',
          brand: 'Xixo',
          quantity: 1,
          unit: 'db',
          normalizedQuantity: 1.5,
          unitPrice: 450,
          totalPrice: 450,
          position: 1,
        },
      ],
      raw: true,
    });

    const products = await helpers.listProducts({ raw: true });
    const target = products.find((p) => p.name === 'Flavored water')!;
    const source = products.find((p) => p.name === 'Xixo flavored water')!;

    // Update categoryId & name
    const updatedProduct = await helpers.updateProduct({
      productId: target.id,
      categoryId: category.id,
      raw: true,
    });
    expect(updatedProduct.categoryId).toBe(category.id);

    // Non-empty delete must be rejected
    const nonEmptyDelete = await helpers.deleteProduct({ productId: source.id, raw: false });
    expect(nonEmptyDelete.statusCode).toBe(ERROR_CODES.ValidationError);

    // Inspect details & reassign Xixo item directly to target group
    const sourceDetails = await helpers.getProductDetails({ productId: source.id, raw: true });
    expect(sourceDetails.items).toHaveLength(1);
    const reassigned = await helpers.updateReceiptItem({
      itemId: sourceDetails.items[0]!.id,
      productId: target.id,
      brand: 'XIXO',
      raw: true,
    });
    expect(reassigned.productId).toBe(target.id);
    expect(reassigned.brand).toBe('XIXO');

    // Now `source` has 0 items, so deleting it succeeds
    const emptyDelete = await helpers.deleteProduct({ productId: source.id, raw: false });
    expect(emptyDelete.statusCode).toBe(200);

    // Reassigning created an alias on target; delete one alias and confirm it's removed
    const targetDetails = await helpers.getProductDetails({ productId: target.id, raw: true });
    expect(targetDetails.aliases.length).toBeGreaterThanOrEqual(2);
    const aliasToRemove = targetDetails.aliases[0]!;
    const deleteAliasRes = await helpers.deleteProductAlias({ aliasId: aliasToRemove.id, raw: false });
    expect(deleteAliasRes.statusCode).toBe(200);

    const afterAliasDelete = await helpers.getProductDetails({ productId: target.id, raw: true });
    expect(afterAliasDelete.aliases.some((a) => a.id === aliasToRemove.id)).toBe(false);

    // Missing product delete returns 404
    const missingDelete = await helpers.deleteProduct({ productId: NONEXISTENT_ID, raw: false });
    expect(missingDelete.statusCode).toBe(ERROR_CODES.NotFoundError);
  });

  it('merges products and brands cleanly', async () => {
    const account = await helpers.createAccount({ raw: true });
    const [tx] = await helpers.createTransaction({
      payload: helpers.buildTransactionPayload({ accountId: account.id, amount: 1000 }),
      raw: true,
    });

    await helpers.saveReceiptItems({
      transactionId: tx!.id,
      items: [
        {
          rawName: 'MILK 2.8% A',
          newProductName: 'Milk',
          defaultUnit: 'l',
          brand: 'Mizo',
          quantity: 1,
          unit: 'l',
          normalizedQuantity: 1,
          unitPrice: 500,
          totalPrice: 500,
          position: 0,
        },
        {
          rawName: 'MILK B',
          newProductName: 'Whole Milk',
          defaultUnit: 'l',
          brand: 'MIZO dairy',
          quantity: 1,
          unit: 'l',
          normalizedQuantity: 1,
          unitPrice: 500,
          totalPrice: 500,
          position: 1,
        },
      ],
      raw: true,
    });

    const products = await helpers.listProducts({ raw: true });
    const target = products.find((p) => p.name === 'Milk')!;
    const source = products.find((p) => p.name === 'Whole Milk')!;

    const merged = await helpers.mergeProducts({
      targetProductId: target.id,
      sourceProductIds: [source.id],
      raw: true,
    });
    expect(merged.itemCount).toBe(2);
    expect((await helpers.listProducts({ raw: true })).some((p) => p.id === source.id)).toBe(false);

    const brandsBefore = await helpers.listBrands({ raw: true });
    expect(brandsBefore).toHaveLength(2);

    await helpers.mergeBrands({
      targetBrand: 'Mizo',
      sourceNormalizedBrands: brandsBefore.map((b) => b.normalizedBrand),
      raw: true,
    });

    const brandsAfter = await helpers.listBrands({ raw: true });
    expect(brandsAfter).toHaveLength(1);
    expect(brandsAfter[0]).toMatchObject({ brand: 'Mizo', itemCount: 2 });
  });

  it('computes analytics with multi-filter, store comparison, category breakdown, and inflation', async () => {
    const account = await helpers.createAccount({ raw: true });
    const spar = await helpers.createPayee({ payload: { name: 'Spar' }, raw: true });
    const aldi = await helpers.createPayee({ payload: { name: 'Aldi' }, raw: true });
    const drinksCategory = await helpers.addCustomCategory({ name: 'Drinks', color: '#3b82f6', raw: true });

    const [tx1] = await helpers.createTransaction({
      payload: helpers.buildTransactionPayload({
        accountId: account.id,
        payeeId: spar.id,
        amount: 1000,
        time: '2026-09-01T12:00:00.000Z',
      }),
      raw: true,
    });
    const [tx2] = await helpers.createTransaction({
      payload: helpers.buildTransactionPayload({
        accountId: account.id,
        payeeId: spar.id,
        amount: 1200,
        time: '2026-10-01T12:00:00.000Z',
      }),
      raw: true,
    });
    const [tx3] = await helpers.createTransaction({
      payload: helpers.buildTransactionPayload({
        accountId: account.id,
        payeeId: aldi.id,
        amount: 900,
        time: '2026-10-05T12:00:00.000Z',
      }),
      raw: true,
    });

    const firstSaved = await helpers.saveReceiptItems({
      transactionId: tx1!.id,
      items: [
        {
          rawName: 'ORANGE JUICE 1L',
          newProductName: 'Orange juice',
          defaultUnit: 'l',
          brand: 'Happy Day',
          quantity: 1,
          unit: 'l',
          normalizedQuantity: 1,
          unitPrice: 1000,
          totalPrice: 1000,
          position: 0,
        },
      ],
      raw: true,
    });
    const juiceProductId = firstSaved[0]!.productId!;

    await helpers.updateProduct({ productId: juiceProductId, categoryId: drinksCategory.id, raw: true });

    await helpers.saveReceiptItems({
      transactionId: tx2!.id,
      items: [
        {
          rawName: 'ORANGE JUICE 1L',
          productId: juiceProductId,
          brand: 'Happy Day',
          quantity: 1,
          unit: 'l',
          normalizedQuantity: 1,
          unitPrice: 1200,
          totalPrice: 1200,
          position: 0,
        },
      ],
      raw: true,
    });

    await helpers.saveReceiptItems({
      transactionId: tx3!.id,
      items: [
        {
          rawName: 'RIO D ORO ORANGE 1L',
          productId: juiceProductId,
          brand: 'Rio d Oro',
          quantity: 1,
          unit: 'l',
          normalizedQuantity: 1,
          unitPrice: 900,
          totalPrice: 900,
          position: 0,
        },
      ],
      raw: true,
    });

    const analytics = await helpers.getReceiptAnalytics({
      productIds: [juiceProductId],
      categoryIds: [drinksCategory.id],
      metric: 'unitPrice',
      seriesBy: 'store',
      granularity: 'purchase',
      raw: true,
    });

    expect(analytics.summary.itemCount).toBe(3);
    expect(analytics.summary.totalSpent).toBe(3100);
    expect(analytics.storeComparison).toHaveLength(2);
    expect(analytics.storeComparison[0]).toMatchObject({
      payeeId: aldi.id,
      storeName: 'Aldi',
      latestUnitPrice: 900,
      diffFromCheapestPercent: 0,
    });
    expect(analytics.storeComparison[1]).toMatchObject({
      payeeId: spar.id,
      storeName: 'Spar',
      latestUnitPrice: 1200,
      diffFromCheapestPercent: 33.3,
    });

    expect(analytics.categoryBreakdown).toEqual([
      {
        categoryId: drinksCategory.id,
        categoryName: 'Drinks',
        categoryColor: '#3b82f6',
        totalSpent: 3100,
        itemCount: 3,
        sharePercent: 100,
      },
    ]);

    expect(analytics.inflation).not.toBeNull();
    expect(analytics.inflation!.trackedProductCount).toBe(1);
    expect(analytics.inflation!.basketChangePercent).toBe(-10);
  });

  it('persists receiptItems preferences via PATCH /user/settings', async () => {
    const updated = await helpers.patchUserSettings({
      patch: {
        receiptItems: {
          autoExtractOnUpload: true,
          productNameLanguage: 'hu',
        },
      },
      raw: true,
    });
    expect(updated.receiptItems).toEqual({
      autoExtractOnUpload: true,
      productNameLanguage: 'hu',
    });

    const fetched = await helpers.getUserSettings({ raw: true });
    expect(fetched.receiptItems).toEqual({
      autoExtractOnUpload: true,
      productNameLanguage: 'hu',
    });
  });

  it('seeds receipt shopping subcategories idempotently via POST /categories/seed-receipt-presets', async () => {
    const first = await helpers.seedReceiptCategories({ raw: true });
    expect(first.createdCount).toBe(11);
    expect(first.existingCount).toBe(0);
    expect(first.createdNames).toEqual(expect.arrayContaining(['Meat & Fish', 'DIY & Hardware Tools']));

    const categories = await helpers.getCategoriesList();
    const food = categories.find((cat) => cat.key === 'food');
    const groceries = categories.find((cat) => cat.key === 'groceries');
    const meatAndFish = categories.find((cat) => cat.name === 'Meat & Fish');
    const diyTools = categories.find((cat) => cat.name === 'DIY & Hardware Tools');
    expect(food).toBeTruthy();
    expect(groceries?.parentId).toBe(food?.id);
    expect(meatAndFish?.parentId).toBe(groceries?.id);
    expect(diyTools?.parentId).toBeTruthy();

    const second = await helpers.seedReceiptCategories({ raw: true });
    expect(second.createdCount).toBe(0);
    expect(second.existingCount).toBe(11);
    expect(second.createdNames).toEqual([]);
  });

  it('tracks original shelf price vs coupon discount and switches analytics priceBasis', async () => {
    const account = await helpers.createAccount({ raw: true });
    const store = await helpers.createPayee({ payload: { name: 'Lidl' }, raw: true });
    const [tx] = await helpers.createTransaction({
      payload: helpers.buildTransactionPayload({
        accountId: account.id,
        payeeId: store.id,
        amount: 800,
      }),
      raw: true,
    });

    const saved = await helpers.saveReceiptItems({
      transactionId: tx!.id,
      items: [
        {
          rawName: 'CSIRKEMELL 500G',
          newProductName: 'Chicken breast',
          defaultUnit: 'kg',
          quantity: 1,
          unit: 'db',
          normalizedQuantity: 0.5,
          originalUnitPrice: 1000,
          originalTotalPrice: 1000,
          discountAmount: 200,
          unitPrice: 800,
          totalPrice: 800,
          position: 0,
        },
      ],
      raw: true,
    });

    expect(saved[0]).toMatchObject({
      originalUnitPrice: 1000,
      originalTotalPrice: 1000,
      discountAmount: 200,
      unitPrice: 800,
      totalPrice: 800,
    });

    const listed = await helpers.listReceiptItems({ transactionId: tx!.id, raw: true });
    expect(listed[0]?.originalTotalPrice).toBe(1000);
    expect(listed[0]?.discountAmount).toBe(200);

    const paidAnalytics = await helpers.getReceiptAnalytics({
      productIds: [saved[0]!.productId!],
      metric: 'unitPrice',
      priceBasis: 'paid',
      raw: true,
    });
    expect(paidAnalytics.summary.totalSpent).toBe(800);
    expect(paidAnalytics.summary.totalDiscountSaved).toBe(200);
    expect(paidAnalytics.summary.latestUnitPrice).toBe(1600);

    const originalAnalytics = await helpers.getReceiptAnalytics({
      productIds: [saved[0]!.productId!],
      metric: 'unitPrice',
      priceBasis: 'original',
      raw: true,
    });
    expect(originalAnalytics.priceBasis).toBe('original');
    expect(originalAnalytics.summary.totalSpent).toBe(800);
    expect(originalAnalytics.summary.totalDiscountSaved).toBe(200);
    expect(originalAnalytics.summary.latestUnitPrice).toBe(2000);
    expect(originalAnalytics.series[0]?.points[0]?.value).toBe(2000);
  });

  it('assigns ProductTags, filters analytics by tagIds, and computes tagBreakdown', async () => {
    const account = await helpers.createAccount({ raw: true });
    const store = await helpers.createPayee({ payload: { name: 'Spar' }, raw: true });
    const essentialTag = await helpers.createTag({ payload: { name: 'Essential', color: '#ef4444' }, raw: true });
    const treatTag = await helpers.createTag({ payload: { name: 'Treat', color: '#8b5cf6' }, raw: true });

    const [tx] = await helpers.createTransaction({
      payload: helpers.buildTransactionPayload({
        accountId: account.id,
        payeeId: store.id,
        amount: 2500,
      }),
      raw: true,
    });

    const saved = await helpers.saveReceiptItems({
      transactionId: tx!.id,
      items: [
        {
          rawName: 'MARHAHÚS',
          newProductName: 'Beef',
          defaultUnit: 'kg',
          quantity: 1,
          unit: 'kg',
          normalizedQuantity: 1,
          unitPrice: 2000,
          totalPrice: 2000,
          position: 0,
        },
        {
          rawName: 'CSOKI',
          newProductName: 'Chocolate',
          defaultUnit: 'pcs',
          quantity: 1,
          unit: 'db',
          normalizedQuantity: 1,
          unitPrice: 500,
          totalPrice: 500,
          position: 1,
        },
      ],
      raw: true,
    });

    const beefProductId = saved[0]!.productId!;
    const chocoProductId = saved[1]!.productId!;

    const updatedBeef = await helpers.updateProduct({
      productId: beefProductId,
      tagIds: [essentialTag.id],
      raw: true,
    });
    expect(updatedBeef.tagIds).toEqual([essentialTag.id]);

    await helpers.updateProduct({
      productId: chocoProductId,
      tagIds: [treatTag.id],
      raw: true,
    });

    const allAnalytics = await helpers.getReceiptAnalytics({ raw: true });
    expect(allAnalytics.tagBreakdown).toEqual([
      {
        tagId: essentialTag.id,
        tagName: 'Essential',
        tagColor: '#ef4444',
        totalSpent: 2000,
        itemCount: 1,
        sharePercent: 80,
      },
      {
        tagId: treatTag.id,
        tagName: 'Treat',
        tagColor: '#8b5cf6',
        totalSpent: 500,
        itemCount: 1,
        sharePercent: 20,
      },
    ]);

    const essentialOnly = await helpers.getReceiptAnalytics({
      tagIds: [essentialTag.id],
      raw: true,
    });
    expect(essentialOnly.summary.itemCount).toBe(1);
    expect(essentialOnly.summary.totalSpent).toBe(2000);
  });

  it('syncs transaction splits and product tags (preserving manual tags) and clears splits when single-category', async () => {
    const account = await helpers.createAccount({ raw: true });
    const store = await helpers.createPayee({ payload: { name: 'Lidl' }, raw: true });
    const foodCat = await helpers.addCustomCategory({ name: 'Groceries Receipt', color: '#22c55e', raw: true });
    const diyCat = await helpers.addCustomCategory({ name: 'DIY Tools Receipt', color: '#3b82f6', raw: true });

    const mustTag = await helpers.createTag({ payload: { name: 'MustBuy', color: '#ef4444' }, raw: true });
    const diyTag = await helpers.createTag({ payload: { name: 'Workshop', color: '#0ea5e9' }, raw: true });
    const manualTag = await helpers.createTag({ payload: { name: 'WeekendShop', color: '#f59e0b' }, raw: true });

    const [tx] = await helpers.createTransaction({
      payload: helpers.buildTransactionPayload({
        accountId: account.id,
        payeeId: store.id,
        amount: 10000,
      }),
      raw: true,
    });

    await helpers.addTransactionsToTag({
      tagId: manualTag.id,
      transactionIds: [tx!.id],
      raw: true,
    });

    // Save items with categories & syncTransaction: true
    const saved = await helpers.saveReceiptItems({
      transactionId: tx!.id,
      syncTransaction: true,
      items: [
        {
          rawName: 'PARKSIDE DRILL',
          newProductName: 'Cordless drill',
          categoryId: diyCat.id,
          defaultUnit: 'pcs',
          quantity: 1,
          unit: 'db',
          normalizedQuantity: 1,
          unitPrice: 7000,
          totalPrice: 7000,
          position: 0,
        },
        {
          rawName: 'CHICKEN BREAST',
          newProductName: 'Chicken',
          categoryId: foodCat.id,
          defaultUnit: 'kg',
          quantity: 1,
          unit: 'kg',
          normalizedQuantity: 1,
          unitPrice: 3000,
          totalPrice: 3000,
          position: 1,
        },
      ],
      raw: true,
    });

    await helpers.updateProduct({ productId: saved[0]!.productId!, tagIds: [diyTag.id], raw: true });
    await helpers.updateProduct({ productId: saved[1]!.productId!, tagIds: [mustTag.id], raw: true });

    // Dominant mode (default): DIY (7000) is highest -> primaryCategory=diyCat, split=foodCat(3000), tag=diyTag (+ preserved manualTag)
    const syncRes = await helpers.syncReceiptTransaction({ transactionId: tx!.id, raw: true });
    expect(syncRes).toMatchObject({
      transactionId: tx!.id,
      updated: true,
      primaryCategoryId: diyCat.id,
      splitCount: 1,
      appliedTagIds: [diyTag.id],
    });

    const txAfterDominant = await helpers.getTransactionById({ id: tx!.id, raw: true });
    expect(txAfterDominant?.categoryId).toBe(diyCat.id);
    expect(txAfterDominant?.splits).toHaveLength(1);
    expect(txAfterDominant?.splits?.[0]).toMatchObject({
      categoryId: foodCat.id,
      amount: 3000,
    });
    const dominantTagIds = (txAfterDominant?.tags ?? []).map((tag) => tag.id);
    expect(dominantTagIds).toContain(manualTag.id);
    expect(dominantTagIds).toContain(diyTag.id);
    expect(dominantTagIds).not.toContain(mustTag.id);

    // Switch to 'all' mode and run batch sync-all-categories
    await helpers.patchUserSettings({
      patch: {
        receiptItems: {
          transactionTagSyncMode: 'all',
        },
      },
      raw: true,
    });

    const batchRes = await helpers.syncAllReceiptTransactions({ raw: true });
    expect(batchRes.scannedCount).toBe(1);
    expect(batchRes.updatedCount).toBe(1);

    const txAfterAll = await helpers.getTransactionById({ id: tx!.id, raw: true });
    const allTagIds = (txAfterAll?.tags ?? []).map((tag) => tag.id);
    expect(allTagIds).toEqual(expect.arrayContaining([manualTag.id, diyTag.id, mustTag.id]));

    // Reduce receipt to a single category (foodCat) and re-save with syncTransaction: true -> clears splits
    await helpers.saveReceiptItems({
      transactionId: tx!.id,
      syncTransaction: true,
      items: [
        {
          rawName: 'CHICKEN BREAST',
          productId: saved[1]!.productId!,
          defaultUnit: 'kg',
          quantity: 1,
          unit: 'kg',
          normalizedQuantity: 1,
          unitPrice: 10000,
          totalPrice: 10000,
          position: 0,
        },
      ],
      raw: true,
    });

    const txAfterSingle = await helpers.getTransactionById({ id: tx!.id, raw: true });
    expect(txAfterSingle?.categoryId).toBe(foodCat.id);
    expect(txAfterSingle?.splits ?? []).toHaveLength(0);
    const singleTagIds = (txAfterSingle?.tags ?? []).map((tag) => tag.id);
    expect(singleTagIds).toContain(manualTag.id);
    expect(singleTagIds).toContain(mustTag.id);
    expect(singleTagIds).not.toContain(diyTag.id);
  });
});
