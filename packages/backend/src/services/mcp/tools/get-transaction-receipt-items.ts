import { recordId } from '@common/lib/zod/custom-types';
import { listTransactionReceiptItems } from '@services/receipt-items/receipt-items.service';

import { defineTool } from '../define-tool';

export const getTransactionReceiptItemsTool = defineTool({
  name: 'get_transaction_receipt_items',
  toolset: 'receipt-items',
  access: 'read',
  description: 'List all saved receipt line items for a transaction, ordered by position.',
  input: {
    transactionId: recordId().describe('Transaction id.'),
  },
  run: ({ userId, args }) => listTransactionReceiptItems({ userId, transactionId: args.transactionId }),
});
