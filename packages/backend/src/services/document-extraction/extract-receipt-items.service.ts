import {
  AI_FEATURE,
  AI_PROVIDER,
  type ExtractedReceiptItem,
  type ExtractReceiptItemsResult,
  type RecordId,
} from '@bt/shared/types';
import { t } from '@i18n/index';
import { ValidationError } from '@js/errors';
import { logger } from '@js/utils/logger';
import ProductAliases from '@models/product-aliases.model';
import Products from '@models/products.model';
import ReceiptItems from '@models/receipt-items.model';
import {
  AI_MAX_OUTPUT_TOKENS,
  AI_OUTPUT_TRUNCATED_MESSAGE,
  aiCallGuards,
  createAIClient,
  describeMissingAiConfiguration,
  hitOutputCeiling,
} from '@services/ai';
import { trackAiUsage } from '@services/ai/track-ai-usage';
import { detectMimeType } from '@services/attachments/attachments.service';
import { resolveAiExtractionFailure } from '@services/import-export/core/ai-extraction-failure';
import { extractTextFromFile } from '@services/import-export/statement-parser';
import { normalizeOptionalBrand, normalizeProductText } from '@services/receipt-items/normalize-text';
import { normalizeQuantityAndUnit } from '@services/receipt-items/normalize-units';
import { type FilePart, Output, type TextPart, generateText } from 'ai';
import { Op } from 'sequelize';
import { getDocumentProxy, renderPageAsImage } from 'unpdf';
import { z } from 'zod';

import { knownListParts } from './utils/payee-category-hints';

const MAX_SCANNED_PDF_PAGES = 4;
const TOTAL_MISMATCH_TOLERANCE = 0.05;

const SYSTEM_PROMPT = [
  'You extract individual purchased line items from a receipt or invoice in ANY language or country.',
  'For each purchased product line, report:',
  '- rawName: the exact item text printed on the receipt (keep original language and abbreviations).',
  '- productName: a clean, generic product group name without store codes, brand, or package size (e.g. "Milk 2.8%", "Chicken breast", "Bananas"). If an entry in the Known products list represents the same generic product (even in a different language), copy that exact entry from Known products.',
  '- brand: the manufacturer or store brand if visible on the line (e.g. "Mizo", "Pilos", "Coca-Cola", "Barilla"), copied from Known brands when it matches; null if unbranded or unclear.',
  '- quantity: numeric quantity purchased (e.g. 2 for 2 items, 0.645 for 0.645 kg). Default to 1 if omitted.',
  '- unit: the unit of quantity printed on the line (e.g. "pcs", "db", "kg", "g", "lb", "oz", "l", "ml"), or null if none.',
  '- packageSize and packageUnit: if the product name includes a per-item package weight or volume (e.g. "500g", "1L", "16 oz", "250 ml"), extract the numeric size and unit separately so unit prices can be normalized; otherwise null.',
  '- unitPrice: price for 1 unit (positive number). If an item-level discount line directly below applies to this item (e.g. Rabatt, Discount, Kedvezmény, Coupon), subtract it from totalPrice and adjust unitPrice accordingly.',
  '- totalPrice: final amount paid for this line item after item-level discounts (positive number).',
  'Use standard JSON numbers regardless of whether the receipt prints commas or dots as decimal separators.',
  'Do NOT include non-product lines as items: bottle/container deposits (Pfand, Pant, DRS, Deposit), subtotals, grand totals, VAT/MwSt/Sales Tax summary lines, tips, rounding, loyalty points, or payment lines.',
  'Set isReceipt to false only when the document has no purchasable line items at all (unrelated photo, blank page, contract), and return an empty items array.',
].join(' ');

const aiItemSchema = z.object({
  rawName: z.string(),
  productName: z.string(),
  brand: z.string().nullable(),
  quantity: z.number(),
  unit: z.string().nullable(),
  packageSize: z.number().nullable(),
  packageUnit: z.string().nullable(),
  unitPrice: z.number(),
  totalPrice: z.number(),
});

const aiAnswerSchema = z.object({
  isReceipt: z.boolean(),
  items: z.array(aiItemSchema),
});

async function renderPdfPages({ bytes }: { bytes: Buffer }): Promise<FilePart[]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false });
  try {
    const pages: FilePart[] = [];
    for (let pageNumber = 1; pageNumber <= Math.min(pdf.numPages, MAX_SCANNED_PDF_PAGES); pageNumber++) {
      const png = await renderPageAsImage(pdf, pageNumber, { canvasImport: () => import('@napi-rs/canvas'), scale: 2 });
      pages.push({ type: 'file', data: new Uint8Array(png), mediaType: 'image/png' });
    }
    return pages;
  } finally {
    await pdf.destroy();
  }
}

async function loadKnownCatalog({ userId }: { userId: number }) {
  const [products, aliases, brandRows] = await Promise.all([
    Products.findAll({ where: { userId }, order: [['name', 'ASC']] }),
    ProductAliases.findAll({ where: { userId } }),
    ReceiptItems.findAll({
      where: { userId, brand: { [Op.ne]: null } },
      attributes: ['brand', 'normalizedBrand'],
      group: ['brand', 'normalizedBrand'],
    }),
  ]);

  const productById = new Map(products.map((product) => [product.id, product]));
  const productByNormalizedName = new Map(products.map((product) => [product.normalizedName, product]));

  const aliasesByNormalizedName = new Map<string, ProductAliases[]>();
  for (const alias of aliases) {
    const list = aliasesByNormalizedName.get(alias.normalizedName) ?? [];
    list.push(alias);
    aliasesByNormalizedName.set(alias.normalizedName, list);
  }

  const brandDisplayByNormalized = new Map<string, string>();
  for (const row of brandRows) {
    if (row.brand && row.normalizedBrand && !brandDisplayByNormalized.has(row.normalizedBrand)) {
      brandDisplayByNormalized.set(row.normalizedBrand, row.brand);
    }
  }
  for (const alias of aliases) {
    if (alias.brand && alias.normalizedBrand && !brandDisplayByNormalized.has(alias.normalizedBrand)) {
      brandDisplayByNormalized.set(alias.normalizedBrand, alias.brand);
    }
  }

  return {
    knownProductNames: products.map((product) => product.name),
    knownBrandNames: [...brandDisplayByNormalized.values()],
    productById,
    productByNormalizedName,
    aliasesByNormalizedName,
    brandDisplayByNormalized,
  };
}

function resolveMatchedAlias({
  aliases,
  payeeId,
}: {
  aliases: ProductAliases[] | undefined;
  payeeId: RecordId | null;
}): ProductAliases | null {
  if (!aliases?.length) return null;
  if (payeeId) {
    const storeSpecific = aliases.find((alias) => alias.payeeId === payeeId);
    if (storeSpecific) return storeSpecific;
  }
  return aliases.find((alias) => alias.payeeId === null) ?? aliases[0] ?? null;
}

/**
 * Extracts line items from a receipt image/PDF using the user's AI model,
 * matches them against saved aliases and product groups, and normalizes units.
 * Nothing is written to the database; the caller reviews and persists the result.
 */
export async function extractReceiptItems({
  userId,
  bytes,
  payeeId = null,
  transactionTotal = null,
  allowOperatorKey = false,
}: {
  userId: number;
  bytes: Buffer;
  payeeId?: RecordId | null;
  transactionTotal?: number | null;
  allowOperatorKey?: boolean;
}): Promise<ExtractReceiptItemsResult> {
  const mimeType = detectMimeType({ bytes });
  if (!mimeType) {
    throw new ValidationError({ message: t({ key: 'invoiceMatching.unsupportedFileType' }) });
  }

  const aiClient = await createAIClient({ userId, feature: AI_FEATURE.receiptParsing, allowOperatorKey });
  if (!aiClient) {
    throw new ValidationError({ message: await describeMissingAiConfiguration({ userId }) });
  }

  const catalog = await loadKnownCatalog({ userId });

  let documentParts: Array<TextPart | FilePart> = [{ type: 'file', data: bytes, mediaType: mimeType }];
  if (aiClient.provider === AI_PROVIDER.custom && mimeType === 'application/pdf') {
    const extraction = await extractTextFromFile({ buffer: bytes, fileType: 'pdf' });
    if (extraction.success && extraction.text) {
      documentParts = [{ type: 'text', text: extraction.text }];
    } else if (extraction.errorCode === 'NO_TEXT_CONTENT') {
      documentParts = await renderPdfPages({ bytes });
    } else {
      throw new ValidationError({ message: t({ key: 'invoiceMatching.pdfWithoutText' }) });
    }
  }

  const { abortSignal, maxRetries } = aiCallGuards({ provider: aiClient.provider });

  let answer: z.infer<typeof aiAnswerSchema>;
  try {
    const { output, usage, finishReason } = await generateText({
      model: aiClient.model,
      output: Output.object({ schema: aiAnswerSchema, name: 'receipt_items' }),
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Extract all purchased line items from the attached receipt.' },
            ...knownListParts({ label: 'Known products', names: catalog.knownProductNames }),
            ...knownListParts({ label: 'Known brands', names: catalog.knownBrandNames }),
            ...documentParts,
          ],
        },
      ],
      abortSignal,
      maxRetries,
      maxOutputTokens: AI_MAX_OUTPUT_TOKENS,
    });

    await trackAiUsage({ userId, feature: AI_FEATURE.receiptParsing, aiClient, usage });
    if (hitOutputCeiling({ finishReason, usage })) {
      throw new ValidationError({ message: AI_OUTPUT_TRUNCATED_MESSAGE });
    }

    answer = output;
    logger.info('[Receipt Items] AI extracted items', {
      userId,
      modelId: aiClient.modelId,
      itemCount: answer.items.length,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      finishReason,
    });
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    const failure = await resolveAiExtractionFailure({ userId, aiClient, error, logPrefix: '[Receipt Items]' });
    throw new ValidationError({ message: failure.error.message });
  }

  if (!answer.isReceipt) {
    throw new ValidationError({ message: t({ key: 'invoiceMatching.notAnInvoice' }) });
  }

  const items: ExtractedReceiptItem[] = answer.items
    .filter((item) => item.rawName.trim().length > 0 && Number.isFinite(item.totalPrice) && item.totalPrice > 0)
    .map((item, index) => {
      const rawName = item.rawName.trim();
      const normalizedRawName = normalizeProductText({ raw: rawName });
      const quantity = Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 1;
      const totalPrice = Number(item.totalPrice.toFixed(4));
      const unitPrice =
        Number.isFinite(item.unitPrice) && item.unitPrice > 0
          ? Number(item.unitPrice.toFixed(4))
          : Number((totalPrice / quantity).toFixed(4));

      // Step 1: exact alias lookup (store-specific first, then general)
      const alias = resolveMatchedAlias({
        aliases: catalog.aliasesByNormalizedName.get(normalizedRawName),
        payeeId,
      });
      const aliasProduct = alias ? catalog.productById.get(alias.productId) : undefined;

      // Step 2: match AI's suggested product name against existing Products
      const normalizedSuggestedName = normalizeProductText({ raw: item.productName });
      const existingProduct = !aliasProduct ? catalog.productByNormalizedName.get(normalizedSuggestedName) : undefined;

      const matchedProduct = aliasProduct ?? existingProduct ?? null;
      const matchSource: ExtractedReceiptItem['matchSource'] = aliasProduct
        ? 'alias'
        : existingProduct
          ? 'product'
          : 'new';

      const { brand: cleanedBrand, normalizedBrand } = normalizeOptionalBrand({
        brand: alias?.brand ?? item.brand,
      });
      const resolvedBrand =
        (normalizedBrand ? catalog.brandDisplayByNormalized.get(normalizedBrand) : undefined) ?? cleanedBrand;

      const { normalizedQuantity, normalizedUnit } = normalizeQuantityAndUnit({
        quantity,
        unit: item.unit,
        packageSize: item.packageSize,
        packageUnit: item.packageUnit,
      });

      return {
        rawName,
        suggestedProductId: matchedProduct?.id ?? null,
        suggestedProductName: matchedProduct?.name ?? (item.productName.trim() || rawName),
        brand: resolvedBrand,
        quantity,
        unit: item.unit?.trim() || null,
        normalizedQuantity,
        normalizedUnit,
        unitPrice,
        totalPrice,
        position: index,
        matchSource,
      };
    });

  const itemsTotal = Number(items.reduce((sum, item) => sum + item.totalPrice, 0).toFixed(4));
  const absTxTotal = transactionTotal !== null ? Math.abs(transactionTotal) : null;
  const totalMismatch = absTxTotal !== null && Math.abs(itemsTotal - absTxTotal) > TOTAL_MISMATCH_TOLERANCE;

  return {
    items,
    itemsTotal,
    transactionTotal: absTxTotal,
    totalMismatch,
  };
}