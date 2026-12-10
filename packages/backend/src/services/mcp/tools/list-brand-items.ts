import { listBrandItems } from '@services/receipt-items/products.service';
import { z } from 'zod';

import { defineTool } from '../define-tool';

export const listBrandItemsTool = defineTool({
  name: 'list_brand_items',
  toolset: 'receipt-items',
  access: 'read',
  description: 'List all receipt line items for a given normalized brand.',
  input: {
    normalizedBrand: z.string().trim().min(1).max(120).describe('Normalized brand key (e.g. "mizo", "kinder").'),
  },
  run: ({ userId, args }) => listBrandItems({ userId, normalizedBrand: args.normalizedBrand }),
});
