import { BASE_PRODUCT_UNITS } from '@bt/shared/types';
import { recordId } from '@common/lib/zod/custom-types';
import { saveTransactionReceiptItems } from '@services/receipt-items/receipt-items.service';
import { z } from 'zod';

import { defineTool } from '../define-tool';

const receiptItemInputSchema = z.object({
  rawName: z.string().trim().min(1).max(500),
  productId: recordId().nullable().optional(),
  newProductName: z.string().trim().min(1).max(200).nullable().optional(),
  defaultUnit: z.enum(BASE_PRODUCT_UNITS).nullable().optional(),
  categoryId: recordId().nullable().optional(),
  brand: z.string().trim().max(120).nullable().optional(),
  quantity: z.number().positive(),
  unit: z.string().trim().max(32).nullable().optional(),
  packageSize: z.number().positive().nullable().optional(),
  packageUnit: z.string().trim().max(32).nullable().optional(),
  normalizedQuantity: z.number().positive().nullable().optional(),
  unitPrice: z.number().nonnegative(),
  totalPrice: z.number().nonnegative(),
  originalUnitPrice: z.number().nonnegative().nullable().optional(),
  originalTotalPrice: z.number().nonnegative().nullable().optional(),
  discountAmount: z.number().nonnegative().nullable().optional(),
  position: z.number().int().nonnegative(),
});

export const saveTransactionReceiptItemsTool = defineTool({
  name: 'save_transaction_receipt_items',
  toolset: 'receipt-items',
  access: 'write',
  description:
    'Replace all saved receipt line items on a transaction, learning product aliases for future extractions and optionally syncing transaction category splits and product tags.',
  input: {
    transactionId: recordId().describe('Transaction id.'),
    attachmentId: recordId().nullable().optional().describe('Optional attachment id that sourced these items.'),
    syncTransaction: z
      .boolean()
      .optional()
      .describe('If true, sync transaction categories/splits and product tags immediately (overrides user setting).'),
    items: z.array(receiptItemInputSchema).max(500).describe('Ordered line items for the transaction.'),
  },
  run: ({ userId, args }) =>
    saveTransactionReceiptItems({
      userId,
      transactionId: args.transactionId,
      attachmentId: args.attachmentId ?? null,
      items: args.items,
      syncTransaction: args.syncTransaction,
    }),
});
