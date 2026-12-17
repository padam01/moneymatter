import { recordId } from '@common/lib/zod/custom-types';
import { deleteProductAlias } from '@services/receipt-items/products.service';

import { defineTool } from '../define-tool';

export const deleteProductAliasTool = defineTool({
  name: 'delete_product_alias',
  toolset: 'receipt-items',
  access: 'delete',
  description:
    'Delete a single learned raw receipt product alias rule so future extractions stop auto-mapping that raw text to the product group.',
  input: {
    aliasId: recordId().describe('Product alias id to delete.'),
  },
  run: async ({ userId, args }) => {
    await deleteProductAlias({ userId, aliasId: args.aliasId });
    return { deleted: true, aliasId: args.aliasId };
  },
});
