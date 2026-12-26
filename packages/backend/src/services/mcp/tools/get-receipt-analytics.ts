import {
  RECEIPT_ANALYTICS_GRANULARITIES,
  RECEIPT_ANALYTICS_METRICS,
  RECEIPT_ANALYTICS_PRICE_BASES,
  RECEIPT_ANALYTICS_SERIES_BY,
} from '@bt/shared/types';
import { recordId } from '@common/lib/zod/custom-types';
import { ValidationError } from '@js/errors';
import { getReceiptItemsAnalytics } from '@services/receipt-items/receipt-analytics.service';
import { z } from 'zod';

import { defineTool } from '../define-tool';

const parseDateParam = ({ value, endOfDay }: { value?: string; endOfDay?: boolean }): Date | undefined => {
  if (!value) return undefined;
  if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsedEnd = new Date(`${value}T23:59:59.999Z`);
    if (Number.isNaN(parsedEnd.getTime())) {
      throw new ValidationError({ message: `Invalid date: ${value}` });
    }
    return parsedEnd;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError({ message: `Invalid date: ${value}` });
  }
  return parsed;
};

export const getReceiptAnalyticsTool = defineTool({
  name: 'get_receipt_analytics',
  toolset: 'receipt-items',
  access: 'read',
  description:
    'Analyze receipt line-item spending, unit price trends, store comparisons, category & tag breakdowns, discount savings, and personal inflation.',
  input: {
    productIds: z.array(recordId()).optional().describe('Optional filter by product group ids.'),
    categoryIds: z.array(recordId()).optional().describe('Optional filter by category ids.'),
    excludeCategoryIds: z.array(recordId()).optional().describe('Optional category ids to exclude.'),
    tagIds: z.array(recordId()).optional().describe('Optional filter by tag ids.'),
    payeeIds: z.array(recordId()).optional().describe('Optional filter by store (payee) ids.'),
    brands: z.array(z.string().max(120)).optional().describe('Optional filter by brand names.'),
    dateFrom: z.string().optional().describe('Start date (YYYY-MM-DD or ISO timestamp).'),
    dateTo: z.string().optional().describe('End date (YYYY-MM-DD or ISO timestamp).'),
    metric: z
      .enum(RECEIPT_ANALYTICS_METRICS)
      .default('unitPrice')
      .describe('Series metric: unitPrice, totalSpent, or quantity.'),
    seriesBy: z
      .enum(RECEIPT_ANALYTICS_SERIES_BY)
      .default('store')
      .describe('Series grouping: total, store, brand, or store_brand.'),
    granularity: z
      .enum(RECEIPT_ANALYTICS_GRANULARITIES)
      .default('purchase')
      .describe('Time bucketing: purchase, week, or month.'),
    priceBasis: z
      .enum(RECEIPT_ANALYTICS_PRICE_BASES)
      .default('paid')
      .describe('Use paid prices or original shelf prices before coupons.'),
  },
  run: ({ userId, args }) =>
    getReceiptItemsAnalytics({
      userId,
      productIds: args.productIds,
      categoryIds: args.categoryIds,
      excludeCategoryIds: args.excludeCategoryIds,
      tagIds: args.tagIds,
      payeeIds: args.payeeIds,
      brands: args.brands,
      dateFrom: parseDateParam({ value: args.dateFrom }),
      dateTo: parseDateParam({ value: args.dateTo, endOfDay: true }),
      metric: args.metric,
      seriesBy: args.seriesBy,
      granularity: args.granularity,
      priceBasis: args.priceBasis,
    }),
});
