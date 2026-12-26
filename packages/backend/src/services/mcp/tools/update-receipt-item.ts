import { recordId } from '@common/lib/zod/custom-types';
import { updateReceiptItem } from '@services/receipt-items/products.service';
import { z } from 'zod';

import { defineTool } from '../define-tool';

export const updateReceiptItemTool = defineTool({
  name: 'update_receipt_item',
  toolset: 'receipt-items',
  access: 'write',
  description:
    'Update an individual receipt line item: reassign it to another productId (which teaches ProductAliases), change its brand, quantity, unit, normalizedQuantity, or paid/original/discount prices.',
  input: {
    itemId: recordId().describe('Receipt line item id.'),
    productId: recordId().nullable().optional().describe('Target product group id, or null to unassign.'),
    brand: z.string().trim().max(120).nullable().optional().describe('Brand name, or null to clear.'),
    quantity: z.number().positive().optional().describe('Quantity printed on receipt.'),
    unit: z.string().trim().max(32).nullable().optional().describe('Printed unit (e.g. db, pcs, kg, l), or null.'),
    packageSize: z
      .number()
      .positive()
      .nullable()
      .optional()
      .describe('Per-item package size (e.g. 500 for 500g), or null to clear.'),
    packageUnit: z
      .string()
      .trim()
      .max(32)
      .nullable()
      .optional()
      .describe('Per-item package unit (e.g. g, ml), or null to clear.'),
    normalizedQuantity: z
      .number()
      .positive()
      .nullable()
      .optional()
      .describe('Normalized quantity in base unit (kg, l, pcs) used for unitPrice analytics, or null to clear.'),
    unitPrice: z.number().nonnegative().optional().describe('Paid unit price.'),
    totalPrice: z.number().nonnegative().optional().describe('Paid total line price.'),
    originalUnitPrice: z
      .number()
      .nonnegative()
      .nullable()
      .optional()
      .describe('Shelf unit price before coupon/discount, or null to clear.'),
    originalTotalPrice: z
      .number()
      .nonnegative()
      .nullable()
      .optional()
      .describe('Shelf total price before coupon/discount, or null to clear.'),
    discountAmount: z
      .number()
      .nonnegative()
      .nullable()
      .optional()
      .describe('Positive discount amount saved on this line, or null to clear.'),
  },
  run: ({ userId, args }) =>
    updateReceiptItem({
      userId,
      itemId: args.itemId,
      productId: args.productId,
      brand: args.brand,
      quantity: args.quantity,
      unit: args.unit,
      packageSize: args.packageSize,
      packageUnit: args.packageUnit,
      normalizedQuantity: args.normalizedQuantity,
      unitPrice: args.unitPrice,
      totalPrice: args.totalPrice,
      originalUnitPrice: args.originalUnitPrice,
      originalTotalPrice: args.originalTotalPrice,
      discountAmount: args.discountAmount,
    }),
});
