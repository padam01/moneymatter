import { BASE_PRODUCT_UNITS } from '@bt/shared/types';
import { recordId } from '@common/lib/zod/custom-types';
import { updateProduct } from '@services/receipt-items/products.service';
import { z } from 'zod';

import { defineTool } from '../define-tool';

export const updateProductTool = defineTool({
  name: 'update_product',
  toolset: 'receipt-items',
  access: 'write',
  description:
    'Update a receipt product group: rename it, set or clear its defaultUnit (pcs, kg, l), assign categoryId, or replace its tagIds.',
  input: {
    productId: recordId().describe('Product group id.'),
    name: z.string().trim().min(1).max(200).optional().describe('New product group name.'),
    defaultUnit: z
      .enum(BASE_PRODUCT_UNITS)
      .nullable()
      .optional()
      .describe('Base unit for analytics (pcs, kg, l), or null to clear.'),
    categoryId: recordId().nullable().optional().describe('Category id for auto-split sync, or null to clear.'),
    excludeFromPriceAnalytics: z
      .boolean()
      .optional()
      .describe('When true, exclude this product group from unit-price and inflation analytics while keeping totalSpent.'),
    tagIds: z
      .array(recordId())
      .max(50)
      .optional()
      .describe('Full replacement list of tag ids assigned to this product group.'),
  },
  run: ({ userId, args }) =>
    updateProduct({
      userId,
      productId: args.productId,
      name: args.name,
      defaultUnit: args.defaultUnit,
      categoryId: args.categoryId,
      excludeFromPriceAnalytics: args.excludeFromPriceAnalytics,
      tagIds: args.tagIds,
    }),
});
