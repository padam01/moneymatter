import { seedReceiptCategories } from '@services/receipt-items/seed-receipt-categories.service';

import { defineTool } from '../define-tool';

export const seedReceiptCategoriesTool = defineTool({
  name: 'seed_receipt_categories',
  toolset: 'receipt-items',
  access: 'write',
  description:
    'Idempotently create missing granular grocery & shopping receipt subcategories under Food › Groceries (L3) and Shopping (L2), reparenting any legacy L2 food presets into Groceries.',
  run: ({ userId }) => seedReceiptCategories({ userId }),
});
