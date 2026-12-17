import { recordId } from '@common/lib/zod/custom-types';
import { deleteProduct } from '@services/receipt-items/products.service';

import { defineTool } from '../define-tool';

export const deleteProductTool = defineTool({
  name: 'delete_product',
  toolset: 'receipt-items',
  access: 'delete',
  description:
    'Delete an empty receipt product group (one with zero receipt items) along with its learned aliases. Fails if the product group still has receipt items.',
  input: {
    productId: recordId().describe('Empty product group id to delete.'),
  },
  run: async ({ userId, args }) => {
    await deleteProduct({ userId, productId: args.productId });
    return { deleted: true, productId: args.productId };
  },
});
