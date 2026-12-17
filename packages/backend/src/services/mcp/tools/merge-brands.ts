import { mergeBrands } from '@services/receipt-items/products.service';
import { z } from 'zod';

import { defineTool } from '../define-tool';

export const mergeBrandsTool = defineTool({
  name: 'merge_brands',
  toolset: 'receipt-items',
  access: 'write',
  description: 'Merge one or more source brands into a single canonical targetBrand across all items and aliases.',
  input: {
    targetBrand: z.string().trim().min(1).max(120).describe('Canonical target brand display name to keep.'),
    sourceNormalizedBrands: z
      .array(z.string().trim().min(1).max(120))
      .min(1)
      .max(100)
      .describe('Source normalizedBrand keys to fold into targetBrand.'),
  },
  run: ({ userId, args }) =>
    mergeBrands({
      userId,
      targetBrand: args.targetBrand,
      sourceNormalizedBrands: args.sourceNormalizedBrands,
    }),
});
