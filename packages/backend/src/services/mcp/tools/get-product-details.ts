import { recordId } from '@common/lib/zod/custom-types';
import { getProductDetails } from '@services/receipt-items/products.service';

import { defineTool } from '../define-tool';

export const getProductDetailsTool = defineTool({
  name: 'get_product_details',
  toolset: 'receipt-items',
  access: 'read',
  description:
    'Get full details of a receipt product group: summary, learned raw receipt aliases, and all receipt line items.',
  input: {
    productId: recordId().describe('Product group id.'),
  },
  run: ({ userId, args }) => getProductDetails({ userId, productId: args.productId }),
});
