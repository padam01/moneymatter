import { extractTextFromFile } from '@services/import-export/statement-parser/text-extractor';

import { normalizeCurrency, parseLocalizedNumber } from './ingest-notification.service';

export interface ExtractedInvoiceAmount {
  amount: number;
  currencyCode: string | null;
}

const stripAccentsLower = (raw: string): string =>
  raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

const HIGH_PRIORITY_LABELS = [
  'fizetendo\\s+(?:vegosszeg|osszeg|osszesen|brutto)',
  'osszesen\\s+fizetendo',
  'brutto\\s+(?:vegosszeg|osszesen|ertek)',
  'fizetendo',
  'vegosszeg',
  'grand\\s+total',
  'invoice\\s+total',
  'total\\s+(?:due|paid|amount|to\\s+pay|gross)',
  'amount\\s+(?:due|paid|charged)',
  'balance\\s+due',
  'celkem\\s+k\\s+uhrade',
  'k\\s+uhrade',
  'gesamtbetrag',
  'endbetrag',
  'zu\\s+zahlen',
  'osszesen',
  'total',
];

const CURRENCY_AFTER_RE =
  /([0-9]{1,3}(?:[\s\u00A0\u202F.,][0-9]{3})*(?:[.,][0-9]{1,2})?|[0-9]+(?:[.,][0-9]{1,2})?)\s*(?:,-\s*)?(ft|huf|forint|eur|usd|gbp|chf|pln|czk|ron|€|\$|£)(?![a-z])/gi;

const CURRENCY_BEFORE_RE =
  /(huf|eur|usd|gbp|chf|pln|czk|ron|€|\$|£)\s*([0-9]{1,3}(?:[\s\u00A0\u202F.,][0-9]{3})*(?:[.,][0-9]{1,2})?|[0-9]+(?:[.,][0-9]{1,2})?)/gi;

const BARE_FORMATTED_RE =
  /(?<![0-9][.,])([0-9]{1,3}(?:[\s\u00A0\u202F][0-9]{3})+(?:[.,][0-9]{1,2})?|[0-9]+[.,][0-9]{2})(?![0-9]|[.,][0-9])/g;

const detectDocumentCurrency = (normalized: string): string | null => {
  if (/\b(huf|ft|forint)\b/i.test(normalized)) return 'HUF';
  if (/\b(eur)\b|€/i.test(normalized)) return 'EUR';
  if (/\b(usd)\b|\$/i.test(normalized)) return 'USD';
  if (/\b(gbp)\b|£/i.test(normalized)) return 'GBP';
  if (/\b(chf)\b/i.test(normalized)) return 'CHF';
  if (/\b(czk)\b/i.test(normalized)) return 'CZK';
  if (/\b(pln)\b/i.test(normalized)) return 'PLN';
  if (/\b(ron)\b/i.test(normalized)) return 'RON';
  return null;
};

const parseAmountFromSlice = (
  slice: string,
  fallbackCurrency: string | null,
): ExtractedInvoiceAmount | null => {
  // Strip percentage values (e.g. "27%", "5 %") so VAT rates are never mistaken for amounts.
  const cleaned = slice.replace(/\d+(?:[.,]\d+)?\s*%/g, ' ');

  // Pick the last/gross amount on the row (e.g. "Összesen: <net> Ft  27%  <vat> Ft  <gross> Ft").
  let lastResult: ExtractedInvoiceAmount | null = null;
  for (const afterMatch of cleaned.matchAll(CURRENCY_AFTER_RE)) {
    const val = parseLocalizedNumber(afterMatch[1]!);
    const curr = normalizeCurrency(afterMatch[2]);
    if (val !== null && val > 0 && val < 100_000_000) {
      lastResult = { amount: Math.abs(val), currencyCode: curr ?? fallbackCurrency };
    }
  }
  if (lastResult) return lastResult;

  for (const beforeMatch of cleaned.matchAll(CURRENCY_BEFORE_RE)) {
    const curr = normalizeCurrency(beforeMatch[1]);
    const val = parseLocalizedNumber(beforeMatch[2]!);
    if (val !== null && val > 0 && val < 100_000_000) {
      lastResult = { amount: Math.abs(val), currencyCode: curr ?? fallbackCurrency };
    }
  }
  if (lastResult) return lastResult;

  for (const bareMatch of cleaned.matchAll(BARE_FORMATTED_RE)) {
    const val = parseLocalizedNumber(bareMatch[1]!);
    if (val !== null && val > 0 && val < 100_000_000) {
      lastResult = { amount: Math.abs(val), currencyCode: fallbackCurrency };
    }
  }

  return lastResult;
};

/** Best-effort local invoice total parser using the existing `unpdf` extractor (no AI calls). */
export const extractInvoiceAmountFromText = (rawText: string): ExtractedInvoiceAmount | null => {
  const normalized = stripAccentsLower(rawText).replace(/\s+/g, ' ');
  if (!normalized.trim()) return null;

  const docCurrency = detectDocumentCurrency(normalized);

  for (const label of HIGH_PRIORITY_LABELS) {
    const re = new RegExp(`(?:^|[^a-z])${label}(?:[^a-z]|$)`, 'gi');
    const matches = [...normalized.matchAll(re)];
    // Check from the last occurrence backward (invoice grand totals sit below subtotals).
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      const m = matches[i]!;
      const start = (m.index ?? 0) + m[0].length;
      const slice = normalized.slice(start, start + 64);
      const parsed = parseAmountFromSlice(slice, docCurrency);
      if (parsed) return parsed;
    }
  }

  return null;
};

export const extractInvoiceAmountFromPdf = async (bytes: Buffer): Promise<ExtractedInvoiceAmount | null> => {
  try {
    const result = await extractTextFromFile({ buffer: bytes, fileType: 'pdf' });
    if (!result.success || !result.text) return null;
    return extractInvoiceAmountFromText(result.text);
  } catch {
    return null;
  }
};
