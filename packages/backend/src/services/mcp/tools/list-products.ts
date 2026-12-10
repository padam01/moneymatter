import { listProducts } from '@services/receipt-items/products.service';
import { z } from 'zod';

import { defineTool } from '../define-tool';

export const listProductsTool = defineTool({
  name: 'list_products',
  toolset: 'receipt-items',
  access: 'read',
  description:
    'List receipt product groups with their defaultUnit, categoryId, tagIds, itemCount, and aliasCount. Optionally filter by a substring on product group name.',
  input: {
    search: z.string().trim().max(200).optional().describe('Optional case-insensitive filter on product group name.'),
  },
  run: ({ userId, args }) => listProducts({ userId, search: args.search }),
});
