import { RECEIPT_TRANSACTION_TAG_SYNC_MODES } from '@bt/shared/types';
import { recordId } from '@common/lib/zod/custom-types';
import { syncTransactionFromReceiptItems } from '@services/receipt-items/sync-transaction-from-items.service';
import { z } from 'zod';

import { defineTool } from '../define-tool';

export const syncReceiptTransactionTool = defineTool({
  name: 'sync_receipt_transaction',
  toolset: 'receipt-items',
  access: 'write',
  description:
    'Sync a single transaction’s primary category, TransactionSplits (for multi-category receipts), and product-group tags from its saved receipt line items while preserving manually added transaction tags.',
  input: {
    transactionId: recordId().describe('Transaction id to sync.'),
    tagSyncModeOverride: z
      .enum(RECEIPT_TRANSACTION_TAG_SYNC_MODES)
      .optional()
      .describe('Optional tag sync override: dominant (highest-spend product group tags) or all (every item tag).'),
  },
  run: ({ userId, args }) =>
    syncTransactionFromReceiptItems({
      userId,
      transactionId: args.transactionId,
      tagSyncModeOverride: args.tagSyncModeOverride,
    }),
});
