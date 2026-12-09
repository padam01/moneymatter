/**
 * Canonical, accent- and punctuation-free form for product names, aliases, and brands.
 * Used for indexed lookups so "Tej 2,8%" and "TEJ 2.8%" match identically.
 */
export function normalizeProductText({ raw }: { raw: string }): string {
  return raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeOptionalBrand({ brand }: { brand: string | null | undefined }): {
  brand: string | null;
  normalizedBrand: string | null;
} {
  const trimmed = brand?.trim() ?? '';
  if (!trimmed) {
    return { brand: null, normalizedBrand: null };
  }

  const normalizedBrand = normalizeProductText({ raw: trimmed });
  return {
    brand: trimmed,
    normalizedBrand: normalizedBrand || null,
  };
}