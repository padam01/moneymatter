import { listBrands } from '@services/receipt-items/products.service';

import { defineTool } from '../define-tool';

export const listBrandsTool = defineTool({
  name: 'list_brands',
  toolset: 'receipt-items',
  access: 'read',
  description: 'List all normalized receipt brands with item counts.',
  run: ({ userId }) => listBrands({ userId }),
});
