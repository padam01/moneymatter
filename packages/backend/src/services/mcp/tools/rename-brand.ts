import { renameBrand } from '@services/receipt-items/products.service';
import { z } from 'zod';

import { defineTool } from '../define-tool';

export const renameBrandTool = defineTool({
  name: 'rename_brand',
  toolset: 'receipt-items',
  access: 'write',
  description: 'Rename a brand across all matching receipt items and learned product aliases.',
  input: {
    fromNormalizedBrand: z.string().trim().min(1).max(120).describe('Current normalizedBrand key to rename.'),
    newName: z.string().trim().min(1).max(120).describe('New canonical brand display name.'),
  },
  run: ({ userId, args }) =>
    renameBrand({
      userId,
      fromNormalizedBrand: args.fromNormalizedBrand,
      newName: args.newName,
    }),
});
