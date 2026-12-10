import { RECEIPT_TRANSACTION_TAG_SYNC_MODES } from '@bt/shared/types';
import { syncAllTransactionsFromReceiptItems } from '@services/receipt-items/sync-transaction-from-items.service';
import { z } from 'zod';

import { defineTool } from '../define-tool';

export const syncAllReceiptTransactionsTool = defineTool({
  name: 'sync_all_receipt_transactions',
  toolset: 'receipt-items',
  access: 'write',
  description:
    'Retroactively sync primary categories, TransactionSplits, and product-group tags across all existing transactions that have saved receipt items.',
  input: {
    tagSyncModeOverride: z
      .enum(RECEIPT_TRANSACTION_TAG_SYNC_MODES)
      .optional()
      .describe('Optional tag sync override: dominant (highest-spend product group tags) or all (every item tag).'),
  },
  run: ({ userId, args }) =>
    syncAllTransactionsFromReceiptItems({
      userId,
      tagSyncModeOverride: args.tagSyncModeOverride,
    }),
});
