import {
  AI_FEATURE,
  AI_PROVIDER,
  type ExtractedReceiptItem,
  type ExtractReceiptItemsResult,
  type ReceiptProductNameLanguage,
  type RecordId,
} from '@bt/shared/types';
import { getCurrencyDecimals } from '@common/lib/currency-precision';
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
import { normalizeReceiptItemQuantity } from '@services/receipt-items/normalize-units';
import { getUserSettings } from '@services/user-settings/get-user-settings';
import { type FilePart, Output, type TextPart, generateText } from 'ai';
import { Op } from 'sequelize';
import { getDocumentProxy, renderPageAsImage } from 'unpdf';
import { z } from 'zod';

import { knownListParts, loadPayeeAndCategoryMatcher } from './utils/payee-category-hints';

const MAX_SCANNED_PDF_PAGES = 4;
const TOTAL_MISMATCH_TOLERANCE = 0.05;

const LANGUAGE_DIRECTIVES: Record<ReceiptProductNameLanguage, string> = {
  auto: 'For NEW productName values (when nothing in Known products matches), write them in the same language as the receipt.',
  en: 'For NEW productName values (when nothing in Known products matches), always write them in English.',
  hu: 'For NEW productName values (when nothing in Known products matches), always write them in Hungarian.',
  de: 'For NEW productName values (when nothing in Known products matches), always write them in German.',
  uk: 'For NEW productName values (when nothing in Known products matches), always write them in Ukrainian.',
};

/**
 * Builds the receipt line-item extraction system prompt with stronger product-group
 * reuse rules and the user's preferred naming language for new product groups.
 */
export function buildReceiptItemsSystemPrompt({
  productNameLanguage = 'auto',
}: {
  productNameLanguage?: ReceiptProductNameLanguage;
} = {}): string {
  return [
    'You extract individual purchased line items from a receipt or invoice in ANY language or country.',
    'For each purchased product line, report:',
    '- rawName: the exact item text printed on the receipt (keep original language and abbreviations).',
    '- productName: a clean, generic product group name without store codes, brand, or package size (e.g. "Milk 2.8%", "Chicken breast", "Bananas", "Apple Gala"). ALWAYS inspect the Known products list before creating a new productName. Reuse an existing entry from Known products verbatim when it represents the EXACT SAME product type/variety (even with a different brand, store abbreviation, or package size). HOWEVER, do NOT merge materially different varieties, fat contents, cuts, or types into one generic group — for example keep "Apple Gala" vs "Apple Idared" vs "Apple Pink Lady", "Milk 1.5%" vs "Milk 2.8%" vs "Lactose-free milk", "Chicken breast" vs "Chicken thigh", "Milk chocolate" vs "Dark chocolate", and "Organic" vs regular separate when the receipt specifies the distinction.',
    '- categoryName: if an entry in Known categories fits this product (for example "Food › Meat & Fish" or "Shopping › DIY & Hardware Tools"), copy that exact string from Known categories verbatim; otherwise null.',
    '- brand: the manufacturer or store brand if visible on the line (e.g. "Mizo", "Pilos", "Coca-Cola", "Barilla"), copied from Known brands when it matches; null if unbranded or unclear.',
    '- quantity: numeric quantity purchased (e.g. 2 for 2 items, 0.645 for 0.645 kg). Default to 1 if omitted.',
    '- unit: the unit of quantity printed on the line (e.g. "pcs", "db", "kg", "g", "lb", "oz", "l", "ml"), or null if none.',
    '- packageSize and packageUnit: if the product name includes a per-item package weight or volume (e.g. "500g", "1L", "16 oz", "250 ml"), extract the numeric size and unit separately so unit prices can be normalized; otherwise null.',
    '- originalUnitPrice and originalTotalPrice: if an item-level discount, coupon, or promo line directly below applies to this item (e.g. Rabatt, Discount, Kedvezmény, Kupon, -100 Ft), report the shelf price BEFORE the discount here; otherwise null.',
    '- discountAmount: the positive item-level discount/coupon amount subtracted for this item (e.g. 100 for "-100 Ft"), or null if no discount applies.',
    '- unitPrice: final price paid for 1 unit AFTER subtracting any item-level discount (positive number).',
    '- totalPrice: final amount actually paid for this line item AFTER subtracting any item-level discount (positive number).',
    LANGUAGE_DIRECTIVES[productNameLanguage] ?? LANGUAGE_DIRECTIVES.auto,
    'Use standard JSON numbers regardless of whether the receipt prints commas or dots as decimal separators.',
    'Do NOT include non-product lines as items: bottle/container deposits (Pfand, Pant, DRS, Deposit), subtotals, grand totals, VAT/MwSt/Sales Tax summary lines, tips, rounding, loyalty points, or payment lines.',
    'Do NOT emit restaurant/pizza modifier or option lines (e.g. crust choices like "Vastag tésztával", "Sajtos széllel", or single-topping add-on lines) as standalone products — fold any modifier price into the main dish and omit zero-price option lines.',
    'Set currency to the 3-letter ISO currency code printed for the line items on the receipt (e.g. "HUF", "EUR", "USD", "PLN", "GBP", "CZK"), or null if unclear.',
    'Set isReceipt to false only when the document has no purchasable line items at all (unrelated photo, blank page, contract), and return an empty items array.',
  ].join(' ');
}

const aiItemSchema = z.object({
  rawName: z.string(),
  productName: z.string(),
  categoryName: z.string().nullable(),
  brand: z.string().nullable(),
  quantity: z.number(),
  unit: z.string().nullable(),
  packageSize: z.number().nullable(),
  packageUnit: z.string().nullable(),
  originalUnitPrice: z.number().nullable(),
  originalTotalPrice: z.number().nullable(),
  discountAmount: z.number().nullable(),
  unitPrice: z.number(),
  totalPrice: z.number(),
});

const aiAnswerSchema = z.object({
  isReceipt: z.boolean(),
  currency: z.string().nullable(),
  items: z.array(aiItemSchema),
});

async function renderPdfPages({ bytes }: { bytes: Buffer }): Promise<FilePart[]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes), {
    isEvalSupported: false,
  } as Parameters<typeof getDocumentProxy>[1]);
  try {
    if (pdf.numPages > MAX_SCANNED_PDF_PAGES) {
      logger.warn('[Receipt Items] Scanned PDF exceeds max pages; truncating', {
        totalPages: pdf.numPages,
        maxPages: MAX_SCANNED_PDF_PAGES,
      });
    }
    const pages: FilePart[] = [];
    for (let pageNumber = 1; pageNumber <= Math.min(pdf.numPages, MAX_SCANNED_PDF_PAGES); pageNumber++) {
      const png = await renderPageAsImage(pdf, pageNumber, { canvasImport: () => import('@napi-rs/canvas'), scale: 2 });
      pages.push({ type: 'file', data: new Uint8Array(png), mediaType: 'image/png' });
    }
    return pages;
  } finally {
    await (pdf as { destroy?: () => Promise<void> }).destroy?.();
  }
}

async function loadKnownCatalog({ userId }: { userId: number }) {
  const [products, aliases, itemProductRows, brandRows] = await Promise.all([
    Products.findAll({ where: { userId }, order: [['name', 'ASC']] }),
    ProductAliases.findAll({ where: { userId } }),
    ReceiptItems.findAll({
      where: { userId, productId: { [Op.ne]: null } },
      attributes: ['productId'],
    }),
    ReceiptItems.findAll({
      where: { userId, brand: { [Op.ne]: null } },
      attributes: ['brand', 'normalizedBrand'],
      group: ['brand', 'normalizedBrand'],
    }),
  ]);

  const productUsageCount = new Map<RecordId, number>();
  for (const row of itemProductRows) {
    if (!row.productId) continue;
    productUsageCount.set(row.productId, (productUsageCount.get(row.productId) ?? 0) + 1);
  }

  const sortedProducts = [...products].toSorted((a, b) => {
    const countDiff = (productUsageCount.get(b.id) ?? 0) - (productUsageCount.get(a.id) ?? 0);
    return countDiff !== 0 ? countDiff : a.name.localeCompare(b.name);
  });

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
    knownProductNames: sortedProducts.map((product) => product.name),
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
  catalogUserId,
  bytes,
  payeeId = null,
  transactionTotal = null,
  transactionCurrency = null,
  allowOperatorKey = false,
}: {
  userId: number;
  catalogUserId?: number;
  bytes: Buffer;
  payeeId?: RecordId | null;
  transactionTotal?: number | null;
  transactionCurrency?: string | null;
  allowOperatorKey?: boolean;
}): Promise<ExtractReceiptItemsResult> {
  const effectiveCatalogUserId = catalogUserId ?? userId;
  const mimeType = detectMimeType({ bytes });
  if (!mimeType) {
    throw new ValidationError({ message: t({ key: 'invoiceMatching.unsupportedFileType' }) });
  }

  const aiClient = await createAIClient({ userId, feature: AI_FEATURE.receiptParsing, allowOperatorKey });
  if (!aiClient) {
    throw new ValidationError({ message: await describeMissingAiConfiguration({ userId }) });
  }

  const [catalog, userSettings, categoryMatcher] = await Promise.all([
    loadKnownCatalog({ userId: effectiveCatalogUserId }),
    getUserSettings({ userId }),
    loadPayeeAndCategoryMatcher({ userId: effectiveCatalogUserId }),
  ]);
  const productNameLanguage = userSettings.receiptItems?.productNameLanguage ?? 'auto';
  const systemPrompt = buildReceiptItemsSystemPrompt({ productNameLanguage });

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
      system: systemPrompt,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Extract all purchased line items from the attached receipt.' },
            ...knownListParts({ label: 'Known categories', names: categoryMatcher.knownCategoryNames }),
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

      // Step 2: match AI's suggested product name against existing Products or aliases
      const normalizedSuggestedName = normalizeProductText({ raw: item.productName });
      const existingProduct = !aliasProduct ? catalog.productByNormalizedName.get(normalizedSuggestedName) : undefined;
      const suggestedAlias =
        !aliasProduct && !existingProduct
          ? resolveMatchedAlias({
              aliases: catalog.aliasesByNormalizedName.get(normalizedSuggestedName),
              payeeId,
            })
          : null;
      const aliasSuggestedProduct = suggestedAlias ? catalog.productById.get(suggestedAlias.productId) : undefined;

      const matchedProduct = aliasProduct ?? existingProduct ?? aliasSuggestedProduct ?? null;
      const matchSource: ExtractedReceiptItem['matchSource'] = aliasProduct
        ? 'alias'
        : existingProduct
          ? 'product'
          : aliasSuggestedProduct
            ? 'alias'
            : 'new';

      const { brand: cleanedBrand, normalizedBrand } = normalizeOptionalBrand({
        brand: alias?.brand ?? item.brand,
      });
      const resolvedBrand =
        (normalizedBrand ? catalog.brandDisplayByNormalized.get(normalizedBrand) : undefined) ?? cleanedBrand;

      const effectivePackageSize =
        item.packageSize && Number.isFinite(item.packageSize) && item.packageSize > 0
          ? item.packageSize
          : alias?.defaultPackageSize && alias.defaultPackageSize > 0
            ? alias.defaultPackageSize
            : null;
      const effectivePackageUnit =
        item.packageSize && Number.isFinite(item.packageSize) && item.packageSize > 0
          ? item.packageUnit
          : alias?.defaultPackageSize && alias.defaultPackageSize > 0
            ? alias.defaultPackageUnit
            : item.packageUnit;

      const { normalizedQuantity, normalizedUnit } = normalizeReceiptItemQuantity({
        quantity,
        unit: item.unit,
        packageSize: effectivePackageSize,
        packageUnit: effectivePackageUnit,
        rawName,
      });

      const rawDiscount =
        item.discountAmount !== null && Number.isFinite(item.discountAmount) && item.discountAmount > 0
          ? Number(item.discountAmount.toFixed(4))
          : null;
      const rawOriginalTotal =
        item.originalTotalPrice !== null &&
        Number.isFinite(item.originalTotalPrice) &&
        item.originalTotalPrice > totalPrice
          ? Number(item.originalTotalPrice.toFixed(4))
          : null;
      const originalTotalPrice =
        rawOriginalTotal ?? (rawDiscount !== null ? Number((totalPrice + rawDiscount).toFixed(4)) : null);
      const discountAmount =
        originalTotalPrice !== null
          ? (rawDiscount ?? Number(Math.max(0, originalTotalPrice - totalPrice).toFixed(4)))
          : null;
      const originalUnitPrice =
        originalTotalPrice !== null
          ? item.originalUnitPrice !== null && Number.isFinite(item.originalUnitPrice) && item.originalUnitPrice > 0
            ? Number(item.originalUnitPrice.toFixed(4))
            : Number((originalTotalPrice / quantity).toFixed(4))
          : null;

      const suggestedCategoryId =
        matchedProduct?.categoryId ??
        categoryMatcher.suggest({ payeeName: null, categoryName: item.categoryName }).suggestedCategoryId ??
        null;

      return {
        rawName,
        suggestedProductId: matchedProduct?.id ?? null,
        suggestedProductName: matchedProduct?.name ?? (item.productName.trim() || rawName),
        suggestedCategoryId,
        brand: resolvedBrand,
        quantity,
        unit: item.unit?.trim() || null,
        packageSize: effectivePackageSize,
        packageUnit: effectivePackageUnit?.trim() || null,
        normalizedQuantity,
        normalizedUnit,
        unitPrice,
        totalPrice,
        originalUnitPrice,
        originalTotalPrice,
        discountAmount,
        position: index,
        matchSource,
      };
    });

  let itemsTotal = Number(items.reduce((sum, item) => sum + item.totalPrice, 0).toFixed(4));
  const absTxTotal = transactionTotal !== null ? Math.abs(transactionTotal) : null;

  // Auto-scale foreign-currency invoices (e.g. EUR/USD/PLN receipt against HUF/USD transaction)
  // only when the detected receipt currency differs from the transaction currency.
  const CURRENCY_ALIASES: Record<string, string> = {
    FT: 'HUF',
    '€': 'EUR',
    EURO: 'EUR',
    $: 'USD',
    'US$': 'USD',
    '£': 'GBP',
    '₴': 'UAH',
    ГРН: 'UAH',
    ZŁ: 'PLN',
    ZL: 'PLN',
    KČ: 'CZK',
    KC: 'CZK',
  };
  const normalizeCurrencyCode = (code: string | null | undefined): string | null => {
    const trimmed = code?.trim();
    if (!trimmed) return null;
    const upper = trimmed.toUpperCase();
    return CURRENCY_ALIASES[upper] ?? upper;
  };

  const receiptCurrency = normalizeCurrencyCode(answer.currency);
  const txCurrency = normalizeCurrencyCode(transactionCurrency);
  const currencyDiffers = Boolean(receiptCurrency && txCurrency && receiptCurrency !== txCurrency);

  if (absTxTotal !== null && absTxTotal > 0 && itemsTotal > 0 && items.length > 0 && currencyDiffers) {
    const ratio = absTxTotal / itemsTotal;
    let decimals = 2;
    if (txCurrency) {
      try {
        decimals = await getCurrencyDecimals({ userId: effectiveCatalogUserId, code: txCurrency });
      } catch {
        decimals = 2;
      }
    }
    const minUnit = Math.pow(10, -decimals);
    const scaleMoney = (val: number | null): number | null =>
      val !== null ? Number((val * ratio).toFixed(decimals)) : null;

    const scaledTotals = items.map((item) => Number((item.totalPrice * ratio).toFixed(decimals)));
    let diff = Number((absTxTotal - scaledTotals.reduce((sum, val) => sum + val, 0)).toFixed(decimals));

    if (diff > 0) {
      const lastIdx = scaledTotals.length - 1;
      scaledTotals[lastIdx] = Number((scaledTotals[lastIdx]! + diff).toFixed(decimals));
    } else if (diff < 0) {
      let excess = Number((-diff).toFixed(decimals));
      const indicesBySize = scaledTotals
        .map((_, idx) => idx)
        .toSorted((a, b) => scaledTotals[b]! - scaledTotals[a]!);

      for (const idx of indicesBySize) {
        if (excess <= 0) break;
        const reducible = Number(Math.max(0, scaledTotals[idx]! - minUnit).toFixed(decimals));
        if (reducible <= 0) continue;
        const cut = Number(Math.min(excess, reducible).toFixed(decimals));
        scaledTotals[idx] = Number((scaledTotals[idx]! - cut).toFixed(decimals));
        excess = Number((excess - cut).toFixed(decimals));
      }

      if (excess > 0) {
        for (const idx of indicesBySize) {
          if (excess <= 0) break;
          const cut = Number(Math.min(excess, scaledTotals[idx]!).toFixed(decimals));
          scaledTotals[idx] = Number((scaledTotals[idx]! - cut).toFixed(decimals));
          excess = Number((excess - cut).toFixed(decimals));
        }
      }
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const scaledTotal = scaledTotals[i]!;
      item.totalPrice = scaledTotal;
      item.unitPrice = item.quantity > 0 ? Number((scaledTotal / item.quantity).toFixed(4)) : scaledTotal;

      if (item.originalTotalPrice !== null) {
        const scaledOrig = scaleMoney(item.originalTotalPrice);
        item.originalTotalPrice = scaledOrig !== null && scaledOrig > scaledTotal ? scaledOrig : null;
        item.discountAmount =
          item.originalTotalPrice !== null
            ? Number(Math.max(0, item.originalTotalPrice - scaledTotal).toFixed(decimals))
            : null;
      } else if (item.discountAmount !== null) {
        const scaledDiscount = scaleMoney(item.discountAmount);
        if (scaledDiscount !== null && scaledDiscount > 0) {
          item.discountAmount = scaledDiscount;
          item.originalTotalPrice = Number((scaledTotal + scaledDiscount).toFixed(decimals));
        } else {
          item.discountAmount = null;
          item.originalTotalPrice = null;
        }
      }

      item.originalUnitPrice =
        item.originalTotalPrice !== null
          ? item.quantity > 0
            ? Number((item.originalTotalPrice / item.quantity).toFixed(4))
            : item.originalTotalPrice
          : null;
    }

    logger.info('[Receipt Items] Scaled foreign-currency items to transaction total', {
      userId,
      receiptCurrency,
      transactionCurrency: txCurrency,
      originalItemsTotal: itemsTotal,
      transactionTotal: absTxTotal,
      ratio: Number(ratio.toFixed(4)),
    });
    itemsTotal = Number(items.reduce((sum, item) => sum + item.totalPrice, 0).toFixed(4));
  }

  const totalMismatch = absTxTotal !== null && Math.abs(itemsTotal - absTxTotal) > TOTAL_MISMATCH_TOLERANCE;

  return {
    items,
    itemsTotal,
    transactionTotal: absTxTotal,
    totalMismatch,
  };
}