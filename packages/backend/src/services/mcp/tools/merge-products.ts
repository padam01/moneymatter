import { recordId } from '@common/lib/zod/custom-types';
import { mergeProducts } from '@services/receipt-items/products.service';
import { z } from 'zod';

import { defineTool } from '../define-tool';

export const mergeProductsTool = defineTool({
  name: 'merge_products',
  toolset: 'receipt-items',
  access: 'delete',
  description:
    'Merge one or more source product groups into a single targetProductId: moves all receipt items and learned aliases, unions product tags, and deletes the source product groups.',
  input: {
    targetProductId: recordId().describe('Target product group id to keep.'),
    sourceProductIds: z
      .array(recordId())
      .min(1)
      .max(100)
      .describe('Source product group ids to merge into targetProductId (deleted after merge).'),
  },
  run: ({ userId, args }) =>
    mergeProducts({
      userId,
      targetProductId: args.targetProductId,
      sourceProductIds: args.sourceProductIds,
    }),
});
