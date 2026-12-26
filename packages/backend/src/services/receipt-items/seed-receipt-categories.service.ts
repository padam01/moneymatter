import { CATEGORY_TYPES, type RecordId, type SeedReceiptCategoriesResult } from '@bt/shared/types';
import Categories from '@models/categories.model';
import { connection } from '@models/index';
import type { Transaction } from 'sequelize';

interface PresetSubcategory {
  parentKey: 'groceries' | 'shopping';
  key: string;
  name: string;
  icon: string;
}

const PARENT_DEFAULTS: Record<'food' | 'shopping', { name: string; color: string; icon: string }> = {
  food: { name: 'Food', color: '#e74c3c', icon: 'food-20-filled' },
  shopping: { name: 'Shopping', color: '#3498db', icon: 'shopping-bag-20-filled' },
};

const RECEIPT_CATEGORY_PRESETS: readonly PresetSubcategory[] = [
  { parentKey: 'groceries', key: 'receipt-meat-fish', name: 'Meat & Fish', icon: 'food-20-filled' },
  { parentKey: 'groceries', key: 'receipt-dairy-eggs', name: 'Dairy & Eggs', icon: 'food-20-filled' },
  { parentKey: 'groceries', key: 'receipt-fruits-vegetables', name: 'Fruits & Vegetables', icon: 'food-20-filled' },
  { parentKey: 'groceries', key: 'receipt-bakery-bread', name: 'Bakery & Bread', icon: 'food-20-filled' },
  { parentKey: 'groceries', key: 'receipt-beverages', name: 'Beverages & Soft Drinks', icon: 'drink-coffee-20-filled' },
  { parentKey: 'groceries', key: 'receipt-snacks-sweets', name: 'Snacks & Sweets', icon: 'food-pizza-20-filled' },
  { parentKey: 'groceries', key: 'receipt-pantry-staples', name: 'Pantry & Staples', icon: 'cart-20-filled' },
  { parentKey: 'groceries', key: 'receipt-frozen-ready', name: 'Frozen & Ready Meals', icon: 'food-20-filled' },
  { parentKey: 'shopping', key: 'receipt-household-cleaning', name: 'Household & Cleaning', icon: 'sparkle-20-filled' },
  { parentKey: 'shopping', key: 'receipt-personal-care', name: 'Personal Care & Hygiene', icon: 'sparkle-20-filled' },
  { parentKey: 'shopping', key: 'receipt-diy-tools', name: 'DIY & Hardware Tools', icon: 'toolbox-20-filled' },
];

async function findOrCreateTopParent({
  userId,
  existingCategories,
  parentKey,
  transaction,
}: {
  userId: number;
  existingCategories: Categories[];
  parentKey: 'food' | 'shopping';
  transaction: Transaction;
}): Promise<Categories> {
  const defaults = PARENT_DEFAULTS[parentKey];
  const existing =
    existingCategories.find((cat) => cat.key === parentKey) ??
    existingCategories.find(
      (cat) =>
        !cat.parentId &&
        (cat.name.trim().toLowerCase() === defaults.name.toLowerCase() ||
          (parentKey === 'food' && cat.name.trim().toLowerCase() === 'food & drinks')),
    );

  if (existing) return existing;

  const created = await Categories.create(
    {
      userId,
      parentId: null,
      key: parentKey,
      name: defaults.name,
      color: defaults.color,
      icon: defaults.icon,
      type: CATEGORY_TYPES.custom,
    },
    { transaction },
  );
  existingCategories.push(created);
  return created;
}

async function findOrCreateGroceriesParent({
  userId,
  existingCategories,
  foodParent,
  transaction,
}: {
  userId: number;
  existingCategories: Categories[];
  foodParent: Categories;
  transaction: Transaction;
}): Promise<Categories> {
  const existing =
    existingCategories.find((cat) => cat.key === 'groceries') ??
    existingCategories.find((cat) => cat.parentId === foodParent.id && cat.name.trim().toLowerCase() === 'groceries');

  if (existing) return existing;

  const created = await Categories.create(
    {
      userId,
      parentId: foodParent.id,
      key: 'groceries',
      name: 'Groceries',
      color: foodParent.color,
      icon: 'cart-20-filled',
      type: CATEGORY_TYPES.custom,
    },
    { transaction },
  );
  existingCategories.push(created);
  return created;
}

/**
 * Idempotently seeds granular receipt-friendly subcategories under `Food › Groceries` (L3)
 * and `Shopping` (L2), reparenting any legacy L2 `Food` food presets into `Groceries`.
 */
export async function seedReceiptCategories({ userId }: { userId: number }): Promise<SeedReceiptCategoriesResult> {
  return connection.sequelize.transaction(async (transaction) => {
    await connection.sequelize.query("SELECT pg_advisory_xact_lock(hashtext('seed_receipt_categories'), :userId)", {
      replacements: { userId },
      transaction,
    });

    const existingCategories = await Categories.findAll({ where: { userId }, transaction });

    const existingByKey = new Map<string, Categories>();
    const existingByName = new Map<string, Categories>();
    for (const cat of existingCategories) {
      if (cat.key) existingByKey.set(cat.key, cat);
      existingByName.set(cat.name.trim().toLowerCase(), cat);
    }

    let foodCache: Categories | null = null;
    let groceriesCache: Categories | null = null;
    let shoppingCache: Categories | null = null;

    const getFoodParent = async (): Promise<Categories> => {
      if (!foodCache) {
        foodCache = await findOrCreateTopParent({ userId, existingCategories, parentKey: 'food', transaction });
      }
      return foodCache;
    };

    const getParent = async ({ parentKey }: { parentKey: 'groceries' | 'shopping' }): Promise<Categories> => {
      if (parentKey === 'shopping') {
        if (!shoppingCache) {
          shoppingCache = await findOrCreateTopParent({
            userId,
            existingCategories,
            parentKey: 'shopping',
            transaction,
          });
        }
        return shoppingCache;
      }

      if (!groceriesCache) {
        const foodParent = await getFoodParent();
        groceriesCache = await findOrCreateGroceriesParent({
          userId,
          existingCategories,
          foodParent,
          transaction,
        });
      }
      return groceriesCache;
    };

    let createdCount = 0;
    let existingCount = 0;
    const createdNames: string[] = [];

    for (const preset of RECEIPT_CATEGORY_PRESETS) {
      const existing = existingByKey.get(preset.key) ?? existingByName.get(preset.name.toLowerCase());
      if (existing) {
        if (preset.parentKey === 'groceries') {
          const foodParent = await getFoodParent();
          if (existing.parentId === foodParent.id) {
            const groceriesParent = await getParent({ parentKey: 'groceries' });
            await existing.update({ parentId: groceriesParent.id }, { transaction });
          }
        }
        existingCount += 1;
        continue;
      }

      const parent = await getParent({ parentKey: preset.parentKey });
      const parentId: RecordId = parent.id;
      const created = await Categories.create(
        {
          userId,
          parentId,
          key: preset.key,
          name: preset.name,
          color: parent.color,
          icon: preset.icon,
          type: CATEGORY_TYPES.custom,
        },
        { transaction },
      );

      existingByKey.set(preset.key, created);
      existingByName.set(preset.name.toLowerCase(), created);
      createdCount += 1;
      createdNames.push(preset.name);
    }

    return { createdCount, existingCount, createdNames };
  });
}
